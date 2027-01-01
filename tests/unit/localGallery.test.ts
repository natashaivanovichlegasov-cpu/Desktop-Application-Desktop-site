// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import {
  deleteLocalGalleryAsset,
  loadLocalGallery,
  saveLocalGalleryAsset,
  setLocalGalleryUserScope,
} from '../../src/lib/localGallery';

describe('localGallery — isolamento por conta Google', () => {
  beforeEach(() => {
    window.localStorage.clear();
    setLocalGalleryUserScope(null);
  });

  it('isola os desenhos entre diferentes contas de usuário', () => {
    setLocalGalleryUserScope('user_alpha');
    saveLocalGalleryAsset({
      id: 'draw-1',
      title: 'Desenho Alpha',
      description: 'Privado',
      category: 'geral',
      width: 400,
      height: 300,
      sizeBytes: 32,
      payloadJson: '{}',
      dataUrl: '',
      updatedAt: 1000,
    });
    expect(loadLocalGallery()).toHaveLength(1);
    expect(loadLocalGallery()[0].title).toBe('Desenho Alpha');

    // Switch account -> must not see Alpha's drawing
    setLocalGalleryUserScope('user_beta');
    expect(loadLocalGallery()).toHaveLength(0);

    saveLocalGalleryAsset({
      id: 'draw-2',
      title: 'Desenho Beta',
      description: 'Privado Beta',
      category: 'geral',
      width: 400,
      height: 300,
      sizeBytes: 32,
      payloadJson: '{}',
      dataUrl: '',
      updatedAt: 2000,
    });
    expect(loadLocalGallery()).toHaveLength(1);
    expect(loadLocalGallery()[0].title).toBe('Desenho Beta');

    deleteLocalGalleryAsset('draw-2');
    expect(loadLocalGallery()).toHaveLength(0);

    // Switch back -> Alpha's drawing remains intact
    setLocalGalleryUserScope('user_alpha');
    expect(loadLocalGallery()).toHaveLength(1);
    expect(loadLocalGallery()[0].title).toBe('Desenho Alpha');
  });
});
