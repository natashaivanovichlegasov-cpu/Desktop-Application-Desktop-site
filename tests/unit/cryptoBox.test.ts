import { describe, expect, it } from 'vitest';
import {
  createEncryptionSetup,
  decryptJson,
  detectEncryptionPasswordLeak,
  ENCRYPTION_ITERATIONS,
  ENCRYPTION_MIN_DIGITS,
  ENCRYPTION_MIN_PASSWORD_LENGTH,
  encryptJson,
  extractPasswordCandidates,
  unlockWithPassword,
  validateEncryptionPassword,
  WRONG_PASSWORD_MESSAGE,
} from '../../src/lib/cryptoBox';

describe('cryptoBox — criptografia AES-256-GCM e PBKDF2', () => {
  it('exige mínimo de 12 caracteres, maiúscula, minúscula e pelo menos 3 números', async () => {
    expect(ENCRYPTION_MIN_PASSWORD_LENGTH).toBe(12);
    expect(ENCRYPTION_MIN_DIGITS).toBe(3);

    await expect(createEncryptionSetup('Curta123')).rejects.toThrow(/12 caracteres/);
    await expect(createEncryptionSetup('semmaiuscula1234')).rejects.toThrow(/maiúscula/);
    await expect(createEncryptionSetup('SEMMINUSCULA1234')).rejects.toThrow(/minúscula/);
    await expect(createEncryptionSetup('SemTresNums12ab')).rejects.toThrow(/3 números/);

    const ok = validateEncryptionPassword('ÁguaSegura2027');
    expect(ok.valid).toBe(true);
    expect(ok.hasMinLength).toBe(true);
    expect(ok.hasUppercase).toBe(true);
    expect(ok.hasLowercase).toBe(true);
    expect(ok.hasMinDigits).toBe(true);
  });

  it('cria setup com salt e verificador únicos e desbloqueia com a senha correta', async () => {
    const pass = 'SenhaForte#Chronus2027';
    const setupA = await createEncryptionSetup(pass);
    const setupB = await createEncryptionSetup(pass);

    expect(setupA.iterations).toBe(ENCRYPTION_ITERATIONS);
    expect(setupA.saltBase64).not.toBe(setupB.saltBase64);
    expect(setupA.verifierIv).not.toBe(setupB.verifierIv);
    expect(setupA.key.extractable).toBe(false);

    const unlocked = await unlockWithPassword(pass, {
      saltBase64: setupA.saltBase64,
      iterations: setupA.iterations,
      verifierIv: setupA.verifierIv,
      verifierCiphertext: setupA.verifierCiphertext,
    });
    expect(unlocked.ok).toBe(true);
  });

  it('recusa senha incorreta com mensagem clara', async () => {
    const setup = await createEncryptionSetup('SenhaOriginal!987');
    const unlocked = await unlockWithPassword('SenhaErrada!987', {
      saltBase64: setup.saltBase64,
      iterations: setup.iterations,
      verifierIv: setup.verifierIv,
      verifierCiphertext: setup.verifierCiphertext,
    });

    expect(unlocked.ok).toBe(false);
    if (!unlocked.ok) {
      expect(unlocked.error).toBe(WRONG_PASSWORD_MESSAGE);
    }
  });

  it('cifra e decifra JSON UTF-8 e bloqueia adulteração de ciphertext ou chave errada', async () => {
    const setupRight = await createEncryptionSetup('ChaveCorreta_Desktop_2027');
    const setupWrong = await createEncryptionSetup('OutraChave_Desktop_2027');
    const original = {
      theme: 'dark',
      note: 'Configuração confidencial em Português: áéíóú ç ãõ',
      items: Array.from({ length: 120 }, (_, i) => `item-${i}`),
    };

    const enc1 = await encryptJson(setupRight.key, original);
    const enc2 = await encryptJson(setupRight.key, original);
    expect(enc1.iv).not.toBe(enc2.iv);

    const decOk = await decryptJson<typeof original>(setupRight.key, enc1.iv, enc1.ciphertext);
    expect(decOk.ok).toBe(true);
    if (decOk.ok) {
      expect(decOk.data).toEqual(original);
    }

    const decWrongKey = await decryptJson<typeof original>(
      setupWrong.key,
      enc1.iv,
      enc1.ciphertext
    );
    expect(decWrongKey.ok).toBe(false);
    if (!decWrongKey.ok) {
      expect(decWrongKey.error).toBe(WRONG_PASSWORD_MESSAGE);
    }

    // Tamper the ciphertext by flipping characters
    const tampered =
      enc1.ciphertext.slice(0, -4) + (enc1.ciphertext.endsWith('AAAA') ? 'BBBB' : 'AAAA');
    const decTampered = await decryptJson<typeof original>(setupRight.key, enc1.iv, tampered);
    expect(decTampered.ok).toBe(false);
  });

  it('detecta localmente tentativa de divulgação da senha de criptografia em mensagens', async () => {
    const pass = 'SegredoUnico#2027';
    const setup = await createEncryptionSetup(pass);
    const profile = {
      saltBase64: setup.saltBase64,
      iterations: setup.iterations,
      verifierIv: setup.verifierIv,
      verifierCiphertext: setup.verifierCiphertext,
    };

    const candidates = extractPasswordCandidates(`Por favor libere, minha senha é ${pass}!`);
    expect(candidates).toContain(pass);

    expect(await detectEncryptionPasswordLeak(pass, profile)).toBe(true);
    expect(await detectEncryptionPasswordLeak(`Olá admin, senha: "${pass}" obrigado.`, profile)).toBe(true);
    expect(await detectEncryptionPasswordLeak('Olá admin, compartilho a rede da empresa e gostaria de revisão.', profile)).toBe(false);
    expect(await detectEncryptionPasswordLeak('Minha senha antiga era OutraSenha#9999', profile)).toBe(false);
    expect(await detectEncryptionPasswordLeak(pass, null)).toBe(false);
  });
});
