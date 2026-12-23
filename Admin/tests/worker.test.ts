import { describe, it, expect } from 'vitest';
import { allowedRequest } from '../worker/capture-worker';

describe('capture worker request isolation', () => {
  const origin = 'http://127.0.0.1:8787';
  it('allows only exact scoped local resources', () => {
    for (const path of ['/capture/job', '/api/v1/worker/jobs/job', '/files/asset.obj', '/assets/app-123.js'])
      expect(allowedRequest(origin + path, origin, 'job', 'asset.obj')).toBe(true);
    expect(allowedRequest(origin + '/files/asset.blend', origin, 'job', 'asset.blend')).toBe(true);
    expect(allowedRequest(origin + '/files/asset.obj', origin, 'job', 'asset.blend')).toBe(false);
    expect(allowedRequest(origin + '/files/asset/companions/diffuse.png', origin, 'job', 'asset.blend')).toBe(true);
    expect(allowedRequest(origin + '/files/other/companions/diffuse.png', origin, 'job', 'asset.blend')).toBe(false);
    for (const url of [
      'https://evil.example/texture.png',
      origin + '/files/other.obj',
      origin + '/api/v1/assets',
      origin + '/admin/',
      origin + '/capture/other',
      origin + '/assets/../files/other.obj',
      'data:image/png;base64,AAA',
    ])
      expect(allowedRequest(url, origin, 'job', 'asset.obj')).toBe(false);
  });
  it('allows companion manifest and declared companion files only for the job asset', () => {
    for (const path of [
      '/files/asset/companions',
      '/files/asset/companions/diffuse.png',
      '/files/asset/companions/textures/base%20color.png',
      '/files/asset/companions/a_b/c-d.jpg',
    ])
      expect(allowedRequest(origin + path, origin, 'job', 'asset.obj'), path).toBe(true);
    for (const path of [
      '/files/other/companions',
      '/files/other/companions/diffuse.png',
      '/files/asset/companions?x=1',
      '/files/asset/companions/diffuse.png?x=1',
      '/files/asset/companions/diffuse.png#fragment',
      '/files/asset/companions/',
      '/files/asset/companions//diffuse.png',
      '/files/asset/companions/../other.png',
      '/files/asset/companions/%2e%2e/other.png',
      '/files/asset/companions/a/%2E%2E/b.png',
      '/files/asset/companions/a%2fb.png',
      '/files/asset/companions/a%5cb.png',
      '/files/asset/companions/C:/evil.png',
      '/files/asset/companions/%00.png',
      '/files/asset/companions/%E0%A4%A.png',
      '/files/asset/companionsevil.png',
    ])
      expect(allowedRequest(origin + path, origin, 'job', 'asset.obj'), path).toBe(false);
    expect(allowedRequest('https://evil.example/files/asset/companions/diffuse.png', origin, 'job', 'asset.obj')).toBe(false);
    expect(allowedRequest('http://127.0.0.1:8788/files/asset/companions/diffuse.png', origin, 'job', 'asset.obj')).toBe(false);
  });
});
