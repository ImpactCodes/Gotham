import { vi } from 'vitest';
// jsdom kennt diese Browser-APIs nicht
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as any;
window.matchMedia ??= vi.fn().mockImplementation((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as any;
