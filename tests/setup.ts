import { beforeEach, vi } from 'vitest';

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(() => {
      throw new Error('Unstubbed network call attempted in a test — mock fetch explicitly with vi.stubGlobal.');
    })
  );
});
