import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as voidClient from 'void/pages-client';
import { runtimeModule } from './compile-runtime.mjs';
const local = await import(
  await runtimeModule(
    new URL('../packages/void-plugin-hono-jsx/src/runtime/pages/form-errors.ts', import.meta.url),
  )
);

const errors = {
  name: 'Required',
  'profile.name': 'Too short',
  'profile.address.city': 'Unknown city',
  'contacts.0.email': 'Invalid email',
  'contacts.1.email': 'Invalid email',
  'settings.theme.dark': 'Unsupported',
};
const before = {
  name: '',
  profile: { name: 'A', address: { city: 'X' } },
  contacts: [{ email: 'a' }, { email: 'b' }],
  settings: { 'theme.dark': 'on' },
};

test('editing a nested value clears only the errors below the changed path', () => {
  const edits = [
    [{ ...before, profile: { ...before.profile, name: 'Alice' } }, ['profile.name']],
    [
      { ...before, contacts: [{ email: 'a@example.com' }, before.contacts[1]] },
      ['contacts.0.email'],
    ],
    [{ ...before, profile: { name: 'A' } }, ['profile.address.city']],
    [{ ...before, contacts: [] }, ['contacts.0.email', 'contacts.1.email']],
    [{ ...before, settings: { 'theme.dark': 'off' } }, ['settings.theme.dark']],
    [{ ...before, name: 'Bob' }, ['name']],
    [structuredClone(before), []],
  ];
  for (const [after, expected] of edits)
    assert.deepEqual(local.changedFormErrorKeys(errors, before, after), expected);
});

test('clearing a parent field clears its descendants but not siblings with a shared prefix', () => {
  const withSibling = { ...errors, profileName: 'Other' };
  const data = { ...before, profileName: '' };
  assert.deepEqual(local.formErrorKeysWithin(withSibling, ['profile'], data), [
    'profile.name',
    'profile.address.city',
  ]);
  assert.deepEqual(local.formErrorKeysWithin(withSibling, ['contacts.1'], data), [
    'contacts.1.email',
  ]);
  assert.deepEqual(local.omitFormErrors(withSibling, []), withSibling);
  assert.equal(local.omitFormErrors(withSibling, []), withSibling);
  assert.deepEqual(Object.keys(local.omitFormErrors(withSibling, ['name', 'profileName'])), [
    'profile.name',
    'profile.address.city',
    'contacts.0.email',
    'contacts.1.email',
    'settings.theme.dark',
  ]);
});

test('the local helpers match Void when the installed version provides them', (t) => {
  if (typeof voidClient.changedFormErrorKeys !== 'function') return t.skip('Void before 1.12');
  const values = [
    before,
    { ...before, profile: { name: 'B' } },
    { ...before, contacts: [{ email: 'c' }] },
    { ...before, settings: null },
    {},
  ];
  for (const previous of values)
    for (const next of values)
      assert.deepEqual(
        local.changedFormErrorKeys(errors, previous, next),
        voidClient.changedFormErrorKeys(errors, previous, next),
      );
  for (const fields of [['profile'], ['contacts.0'], ['settings.theme'], ['name', 'contacts']])
    assert.deepEqual(
      local.formErrorKeysWithin(errors, fields, before),
      voidClient.formErrorKeysWithin(errors, fields, before),
    );
});
