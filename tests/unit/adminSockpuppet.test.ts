import { describe, expect, it } from 'vitest';
import {
  analyzeSockpuppetClusters,
  AUTO_BLOCK_SCORE_THRESHOLD,
  BOOTSTRAP_BUREAUCRAT_EMAILS,
  csvEscapeCell,
  evaluateAutoSockpuppetBlock,
  exportAuditCsv,
  exportUsersCsv,
  getStaffUnlockCooldownSeconds,
  isProtectedBureaucratEmail,
  maskIpForPrivacy,
  scoreToSeverity,
  type AuditLogView,
  type IpFlagView,
  type UserDirectoryView,
  type UserSessionView,
} from '../../src/lib/admin/sockpuppetEngine';
import {
  createEncryptionSetup,
  detectEncryptionPasswordLeak,
  unlockWithPassword,
  validateEncryptionPassword,
} from '../../src/lib/cryptoBox';
import {
  computeIpHash,
  deriveIpPrefix,
  normalizeClientIp,
} from '../../serverSecurity';

function makeUser(overrides: Partial<UserDirectoryView> & { uid: string; email: string }): UserDirectoryView {
  return {
    displayName: overrides.email.split('@')[0],
    role: 'user',
    status: 'active',
    loginCount: 1,
    firstSeenMs: 1_700_000_000_000,
    lastSeenMs: 1_700_000_000_000,
    ...overrides,
  };
}

function makeSession(overrides: Partial<UserSessionView> & { sessionId: string; uid: string; email: string }): UserSessionView {
  return {
    displayName: overrides.email.split('@')[0],
    ip: '198.51.100.10',
    ipPrefix: '198.51.100.0/24',
    ipHash: 'hash_default',
    deviceHash: 'dev_default',
    userAgent: 'TestAgent/1.0',
    createdMs: 1_700_000_000_000,
    ...overrides,
  };
}

describe('Motor CheckUser & Detecção de Contas Fantoches', () => {
  it('não agrupa usuários completamente distintos', () => {
    const users = [
      makeUser({
        uid: 'u1',
        email: 'alice@example.com',
        lastIp: '198.51.100.1',
        lastIpPrefix: '198.51.100.0/24',
        lastIpHash: 'h1',
        lastDeviceHash: 'dev_1',
      }),
      makeUser({
        uid: 'u2',
        email: 'bob@example.com',
        lastIp: '203.0.113.44',
        lastIpPrefix: '203.0.113.0/24',
        lastIpHash: 'h2',
        lastDeviceHash: 'dev_2',
      }),
    ];
    const sessions = [
      makeSession({ sessionId: 's1', uid: 'u1', email: 'alice@example.com', ip: '198.51.100.1', ipPrefix: '198.51.100.0/24', ipHash: 'h1', deviceHash: 'dev_1', screenSig: '1920x1080', timezone: 'America/Sao_Paulo', language: 'pt-BR' }),
      makeSession({ sessionId: 's2', uid: 'u2', email: 'bob@example.com', ip: '203.0.113.44', ipPrefix: '203.0.113.0/24', ipHash: 'h2', deviceHash: 'dev_2', screenSig: '1280x720', timezone: 'UTC', language: 'en-US' }),
    ];

    const res = analyzeSockpuppetClusters(users, sessions, []);
    expect(res.clusters).toHaveLength(0);
    expect(res.userRiskMap.u1.score).toBe(0);
    expect(res.userRiskMap.u2.severity).toBe('none');
    expect(res.ipSummary).toHaveLength(2);
  });

  it('detecta cluster crítico com mesmo IP exato, dispositivo, alternância rápida (<10m) e IP sinalizado', () => {
    const t0 = 1_700_000_000_000;
    const users = [
      makeUser({ uid: 'u1', email: 'conta1@example.com', lastIp: '198.51.100.9', lastIpPrefix: '198.51.100.0/24', lastDeviceHash: 'dev_shared' }),
      makeUser({ uid: 'u2', email: 'conta2@example.com', lastIp: '198.51.100.9', lastIpPrefix: '198.51.100.0/24', lastDeviceHash: 'dev_shared' }),
    ];
    const sessions = [
      makeSession({ sessionId: 's1', uid: 'u1', email: 'conta1@example.com', ip: '198.51.100.9', deviceHash: 'dev_shared', createdMs: t0 }),
      makeSession({ sessionId: 's2', uid: 'u2', email: 'conta2@example.com', ip: '198.51.100.9', deviceHash: 'dev_shared', createdMs: t0 + 3 * 60 * 1000 }),
    ];
    const flags: IpFlagView[] = [
      {
        id: 'flag_1',
        ipOrPrefix: '198.51.100.9',
        status: 'flagged',
        reason: 'Suspeita de spam',
        createdBy: 'admin1',
        createdByEmail: 'admin@example.com',
        createdMs: t0,
        updatedMs: t0,
      },
    ];

    const res = analyzeSockpuppetClusters(users, sessions, flags);
    expect(res.clusters).toHaveLength(1);
    expect(res.clusters[0].severity).toBe('critical');
    expect(res.clusters[0].score).toBe(100);
    expect(res.clusters[0].flaggedIpMatch).toBe(true);
    expect(res.clusters[0].sharedIps).toContain('198.51.100.9');
    expect(res.clusters[0].sharedDevices).toContain('dev_shared');
    expect(res.userRiskMap.u1.linkedUids).toEqual(['u2']);
    expect(res.ipSummary[0].flag?.status).toBe('flagged');
  });

  it('correlaciona contas que compartilham sub-rede /24 e dispositivo mesmo com IPs diferentes', () => {
    const users = [
      makeUser({ uid: 'u1', email: 'a@example.com', lastIp: '192.0.2.10', lastIpPrefix: '192.0.2.0/24', lastDeviceHash: 'dev_x' }),
      makeUser({ uid: 'u2', email: 'b@example.com', lastIp: '192.0.2.25', lastIpPrefix: '192.0.2.0/24', lastDeviceHash: 'dev_x' }),
    ];
    const res = analyzeSockpuppetClusters(users, [], []);
    expect(res.clusters).toHaveLength(1);
    expect(res.clusters[0].score).toBe(65); // 25 (/24) + 40 (device)
    expect(res.clusters[0].severity).toBe('high');
  });

  it('classifica severidade e mascara IPs IPv4 e IPv6 para LGPD', () => {
    expect(scoreToSeverity(0)).toBe('none');
    expect(scoreToSeverity(20)).toBe('low');
    expect(scoreToSeverity(40)).toBe('medium');
    expect(scoreToSeverity(70)).toBe('high');
    expect(scoreToSeverity(90)).toBe('critical');

    expect(maskIpForPrivacy('203.0.113.42')).toBe('203.0.113.***');
    expect(maskIpForPrivacy('2001:db8:abcd:0012::1')).toBe('2001:db8::****');
    expect(maskIpForPrivacy(undefined)).toBe('—');
  });

  it('neutraliza formula injection ao exportar CSV de usuários e auditoria', () => {
    expect(csvEscapeCell('=CMD|"/c calc"!A0')).toBe('"\'=CMD|""/c calc""!A0"');
    expect(csvEscapeCell('+1+1')).toBe('"\'+1+1"');
    expect(csvEscapeCell('@SUM(A1)')).toBe('"\'@SUM(A1)"');
    expect(csvEscapeCell('normal\nline')).toBe('"normal line"');

    const users = [
      makeUser({
        uid: 'u1',
        email: 'u1@example.com',
        displayName: '=HYPERLINK("http://evil")',
        blockReason: '+test',
        blockSource: 'auto_sockpuppet',
        autoBlockScore: 95,
        sockpuppetExempt: false,
      }),
    ];
    const usersCsv = exportUsersCsv(users, {
      u1: { uid: 'u1', score: 0, severity: 'none', linkedUids: [], reasons: [] },
    });
    expect(usersCsv).toContain('"OrigemBloqueio","ScoreAutoBloqueio","IsentoFantoche"');
    expect(usersCsv).toContain('"auto_sockpuppet","95","nao"');
    expect(usersCsv).toContain('"\'=HYPERLINK(""http://evil"")"');
    expect(usersCsv).toContain('"\'+test"');

    const logs: AuditLogView[] = [
      {
        id: 'log1',
        actorUid: 'b1',
        actorEmail: 'burocrata@example.com',
        actorRole: 'bureaucrat',
        action: 'update_role',
        targetType: 'user',
        targetId: 'u1',
        summary: '@injetado',
        createdMs: 1_700_000_000_000,
      },
    ];
    const auditCsv = exportAuditCsv(logs);
    expect(auditCsv).toContain('"\'@injetado"');
  });
});

describe('Bloqueio Automático de Fantoches & Proteção de Burocratas', () => {
  it('protege os dois e-mails burocratas cadastrados (case-insensitive e trim)', () => {
    expect(BOOTSTRAP_BUREAUCRAT_EMAILS).toContain('natashaivanovichlegasov@gmail.com');
    expect(BOOTSTRAP_BUREAUCRAT_EMAILS).toContain('pedrohenriquecardonaperes@gmail.com');

    expect(isProtectedBureaucratEmail('natashaivanovichlegasov@gmail.com')).toBe(true);
    expect(isProtectedBureaucratEmail('  PedroHenriqueCardonaPeres@GMAIL.COM ')).toBe(true);
    expect(isProtectedBureaucratEmail('usuario.comum@gmail.com')).toBe(false);
    expect(isProtectedBureaucratEmail(null)).toBe(false);
  });

  it('nunca bloqueia automaticamente nenhum dos burocratas protegidos, mesmo com IP e dispositivo iguais', () => {
    for (const email of BOOTSTRAP_BUREAUCRAT_EMAILS) {
      const res = evaluateAutoSockpuppetBlock({
        uid: 'uid_burocrata',
        email,
        role: 'user',
        ipMatch: { ownerUid: 'uid_outro', flagged: true },
        deviceMatch: { ownerUid: 'uid_outro', flagged: true },
      });
      expect(res.shouldBlock).toBe(false);
      expect(res.score).toBe(0);
    }
  });

  it('nunca bloqueia automaticamente administradores, burocratas ou contas isentas', () => {
    expect(
      evaluateAutoSockpuppetBlock({
        uid: 'u_admin',
        email: 'admin@example.com',
        role: 'admin',
        ipMatch: { ownerUid: 'uid_outro', flagged: true },
        deviceMatch: { ownerUid: 'uid_outro', flagged: true },
      }).shouldBlock
    ).toBe(false);

    expect(
      evaluateAutoSockpuppetBlock({
        uid: 'u_buro',
        email: 'outro.buro@example.com',
        role: 'bureaucrat',
        ipMatch: { ownerUid: 'uid_outro', flagged: true },
      }).shouldBlock
    ).toBe(false);

    expect(
      evaluateAutoSockpuppetBlock({
        uid: 'u_exempt',
        email: 'legitimo@example.com',
        role: 'user',
        sockpuppetExempt: true,
        ipMatch: { ownerUid: 'uid_outro', flagged: true },
        deviceMatch: { ownerUid: 'uid_outro', flagged: true },
      }).shouldBlock
    ).toBe(false);
  });

  it('bloqueia conta comum ao coincidir IP exato (+50) ou dispositivo + sinalização (+85)', () => {
    const ipOnly = evaluateAutoSockpuppetBlock({
      uid: 'u_alt',
      email: 'alt1@example.com',
      role: 'user',
      ipMatch: { ownerUid: 'u_orig', flagged: false },
    });
    expect(ipOnly.shouldBlock).toBe(true);
    expect(ipOnly.score).toBe(AUTO_BLOCK_SCORE_THRESHOLD);
    expect(ipOnly.matchedUid).toBe('u_orig');

    const devFlagged = evaluateAutoSockpuppetBlock({
      uid: 'u_alt2',
      email: 'alt2@example.com',
      role: 'user',
      deviceMatch: { ownerUid: 'u_orig', flagged: true },
    });
    expect(devFlagged.shouldBlock).toBe(true);
    expect(devFlagged.score).toBe(85);
    expect(devFlagged.matchedUid).toBe('u_orig');

    const both = evaluateAutoSockpuppetBlock({
      uid: 'u_alt3',
      email: 'alt3@example.com',
      role: 'user',
      ipMatch: { ownerUid: 'u_orig', flagged: true },
      deviceMatch: { ownerUid: 'u_orig', flagged: true },
    });
    expect(both.shouldBlock).toBe(true);
    expect(both.score).toBe(100);
  });

  it('não bloqueia quando o sinal pertence ao próprio usuário ou apenas dispositivo não sinalizado (45 < 50)', () => {
    const ownSignal = evaluateAutoSockpuppetBlock({
      uid: 'u_self',
      email: 'self@example.com',
      role: 'user',
      ipMatch: { ownerUid: 'u_self', flagged: true },
      deviceMatch: { ownerUid: 'u_self', flagged: true },
    });
    expect(ownSignal.shouldBlock).toBe(false);
    expect(ownSignal.score).toBe(0);

    const devOnly = evaluateAutoSockpuppetBlock({
      uid: 'u_dev',
      email: 'dev@example.com',
      role: 'user',
      deviceMatch: { ownerUid: 'u_other', flagged: false },
    });
    expect(devOnly.shouldBlock).toBe(false);
    expect(devOnly.score).toBe(45);
  });
});

describe('Utilitários de IP do servidor (serverSecurity)', () => {
  it('normaliza IPv4-mapped IPv6 e deriva prefixos /24 e /64 corretamente', () => {
    expect(normalizeClientIp('::ffff:198.51.100.7')).toBe('198.51.100.7');
    expect(normalizeClientIp('  203.0.113.5<script> ')).toBe('0.0.0.0');
    expect(normalizeClientIp('')).toBe('0.0.0.0');

    expect(deriveIpPrefix('::ffff:198.51.100.7')).toBe('198.51.100.0/24');
    expect(deriveIpPrefix('2001:0db8:85a3:0001:0000:8a2e:0370:7334')).toBe('2001:0db8:85a3:0001::/64');
  });

  it('gera hash HMAC-SHA256 determinístico de 32 caracteres hexadecimais por segredo', () => {
    const h1 = computeIpHash('::ffff:198.51.100.7', 'secret-a');
    const h2 = computeIpHash('198.51.100.7', 'secret-a');
    const h3 = computeIpHash('198.51.100.7', 'secret-b');

    expect(h1).toMatch(/^[0-9a-f]{32}$/);
    expect(h1).toBe(h2);
    expect(h1).not.toBe(h3);
  });
});

describe('Senha Criptografada Adicional da Equipe (Burocratas e Administradores)', () => {
  it('aplica cooldown progressivo após 3 tentativas incorretas de desbloqueio', () => {
    expect(getStaffUnlockCooldownSeconds(0)).toBe(0);
    expect(getStaffUnlockCooldownSeconds(1)).toBe(0);
    expect(getStaffUnlockCooldownSeconds(2)).toBe(0);
    expect(getStaffUnlockCooldownSeconds(3)).toBe(15);
    expect(getStaffUnlockCooldownSeconds(4)).toBe(15);
    expect(getStaffUnlockCooldownSeconds(5)).toBe(30);
    expect(getStaffUnlockCooldownSeconds(6)).toBe(30);
    expect(getStaffUnlockCooldownSeconds(7)).toBe(60);
    expect(getStaffUnlockCooldownSeconds(12)).toBe(60);
  });

  it('rejeita senha fraca e verifica distinção e vazamento contra o verificador adicional', async () => {
    expect(validateEncryptionPassword('Curta123').valid).toBe(false);
    expect(validateEncryptionPassword('semmaiuscula12345').valid).toBe(false);
    expect(validateEncryptionPassword('ApenasDois12').valid).toBe(false);

    const mainPass = 'PrincipalForte2027';
    const staffPass = 'EquipeAdicional987';
    const mainSetup = await createEncryptionSetup(mainPass);
    const staffSetup = await createEncryptionSetup(staffPass);

    const mainVerifier = {
      saltBase64: mainSetup.saltBase64,
      iterations: mainSetup.iterations,
      verifierIv: mainSetup.verifierIv,
      verifierCiphertext: mainSetup.verifierCiphertext,
    };
    const staffVerifier = {
      saltBase64: staffSetup.saltBase64,
      iterations: staffSetup.iterations,
      verifierIv: staffSetup.verifierIv,
      verifierCiphertext: staffSetup.verifierCiphertext,
    };

    // Mesma senha principal coincide com o verificador principal (deve ser rejeitada como senha adicional)
    expect((await unlockWithPassword(mainPass, mainVerifier)).ok).toBe(true);
    // Senha adicional distinta não abre o verificador principal, apenas o adicional
    expect((await unlockWithPassword(staffPass, mainVerifier)).ok).toBe(false);
    expect((await unlockWithPassword(staffPass, staffVerifier)).ok).toBe(true);
    expect((await unlockWithPassword(mainPass, staffVerifier)).ok).toBe(false);

    // Detecção local Zero-Knowledge de vazamento da senha adicional em mensagens
    expect(await detectEncryptionPasswordLeak(`minha senha é ${staffPass}`, staffVerifier)).toBe(true);
    expect(await detectEncryptionPasswordLeak('mensagem segura sem credenciais', staffVerifier)).toBe(false);
  });
});
