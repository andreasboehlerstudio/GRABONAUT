import { describe, expect, it } from 'vitest';
import en from '../static/_locales/en/messages.json';
import de from '../static/_locales/de/messages.json';
import ja from '../static/_locales/ja/messages.json';
import { t } from '../src/shared/i18n';

const placeholders = (message: string) => [...message.matchAll(/\$(\w+)\$/g)].map((m) => m[1]).sort();

describe('extension translations', () => {
  it.each([{ language: 'German', catalog: de }, { language: 'Japanese', catalog: ja }])('keeps all keys and placeholders in $language', ({ catalog }) => {
    expect(Object.keys(catalog).sort()).toEqual(Object.keys(en).sort());
    for (const key of Object.keys(en) as Array<keyof typeof en>) {
      expect(catalog[key].message.trim(), key).not.toBe('');
      expect(placeholders(catalog[key].message), key).toEqual(placeholders(en[key].message));
    }
  });

  it('substitutes values in the English fallback', () => {
    expect(t('sentMany', '3')).toBe('Sent 3 items to GRABONAUT');
    expect(t('captureMimeTypesHint', ['/', '-', '*'])).toBe('One per line. Entries ending in /, - or * are prefixes.');
  });
});
