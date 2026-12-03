import { expect, it } from 'vitest';
import { NATIVE_HOST_NAME } from '../src/shared/protocol';

declare const process: { getBuiltinModule(id: 'node:fs'): { readFileSync(path: URL, encoding: 'utf8'): string } };
const read = (path: string) => process.getBuiltinModule('node:fs').readFileSync(new URL(path, import.meta.url), 'utf8');

it('uses the same extension identities in the manifest builder and native host', () => {
  const rust = read('../../crates/prism-native-host/src/lib.rs');
  const builder = read('../build.mjs');
  expect(NATIVE_HOST_NAME).toBe('dev.grabonaut.host');
  expect(rust).toContain(`pub const HOST_NAME: &str = "${NATIVE_HOST_NAME}";`);
  for (const [js, rs] of [['CHROME_EXTENSION_ID', 'CHROME_EXTENSION_ID'], ['GECKO_ID', 'FIREFOX_EXTENSION_ID']]) {
    const id = new RegExp(`export const ${js} = '([^']+)'`).exec(builder)?.[1];
    expect(id).toBeTruthy();
    expect(rust).toContain(`pub const ${rs}: &str = "${id}";`);
  }
});
