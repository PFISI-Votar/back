import { resolveDni } from '@/auth/utils/resolve-dni.util';

describe('resolveDni', () => {
  it('returns dni when present', () => {
    expect(resolveDni({ dni: '30111222' })).toBe('30111222');
  });

  it('coerces numeric dni values', () => {
    expect(resolveDni({ dni: 30123456 } as never)).toBe('30123456');
  });

  it('falls back to documento and numeroDocumento', () => {
    expect(resolveDni({ documento: '40123456' })).toBe('40123456');
    expect(resolveDni({ numeroDocumento: '50999888' })).toBe('50999888');
  });

  it('reads nested documento objects', () => {
    expect(
      resolveDni({
        documento: { numero: 30123456 },
      } as never),
    ).toBe('30123456');
  });

  it('extracts dni from cuil', () => {
    expect(resolveDni({ cuil: '20-30123456-9' } as never)).toBe('30123456');
  });

  it('returns null when no document field is available', () => {
    expect(resolveDni({ legajo: '14988' })).toBeNull();
  });
});
