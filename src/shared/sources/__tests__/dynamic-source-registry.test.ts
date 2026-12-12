import { afterEach, describe, it, expect, vi } from 'vitest';
import { dynamicSourceRegistry } from '../dynamic-source-registry';

describe('Dynamic Source Security Regression Suite', () => {
  afterEach(() => vi.restoreAllMocks());
    
  it.each([
    ['shinigami', 'Cannot install dynamic source with a built-in source identity'],
    ['kiryuu', 'Source identity reserved for staged adapter'],
    ['Kir-yuu', 'Source identity reserved for staged adapter'],
  ])('rejects a dynamic manifest for %s', async (id, message) => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({
      id,
      name: 'Conflicting Source',
      version: '1.0',
      baseUrl: 'https://fixture.example',
    }));
    
    await expect(dynamicSourceRegistry.install('https://fixture.example/manifest.json')).rejects.toThrow(message);
  });
});
