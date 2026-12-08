import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

// Exercise the real hook's effect callbacks without a DOM. External auth and RTK results
// are synthetic, and only this hook's React scheduling is replaced.
const loader = registerHooks({
  resolve(specifier, context, next) {
    if (!context.parentURL?.endsWith('/hooks/useCreateUser.ts')) return next(specifier, context);
    const modules = {
      react: 'signup-test:react',
      '@/lib/firebase/useSignInWithPopup': 'signup-test:google',
      '@/lib/firebase/EmailAuth/useCreateUserWithEmailAndPassword': 'signup-test:email',
      '../features/users/usersSlice': 'signup-test:mutation',
    };
    return modules[specifier] ? { url: modules[specifier], shortCircuit: true } : next(specifier, context);
  },
  load(url, context, next) {
    const modules = {
      'signup-test:react': `
        export const useCallback = (fn) => fn;
        export const useState = (value) => [value, (next) => globalThis.__signupFixture.messages.push(next)];
        export const useEffect = (fn) => globalThis.__signupFixture.effects.push(fn);`,
      'signup-test:google': 'export const useSignInWithGoogle = () => globalThis.__signupFixture.google;',
      'signup-test:email': 'export default () => [() => {}, undefined, false, undefined];',
      'signup-test:mutation': 'export const useUpdateUserMutation = () => globalThis.__signupFixture.mutation;',
    };
    return modules[url] ? { format: 'module', source: modules[url], shortCircuit: true } : next(url, context);
  },
});
const { useCreateUser } = await import('../src/hooks/useCreateUser.ts');
loader.deregister();
afterEach(() => { delete globalThis.__signupFixture; });

function renderSignup(result, { currentUid = 'signed-in-user', withCredential = true } = {}) {
  const calls = { delete: 0, signOut: 0, upsert: [] };
  const user = {
    uid: 'signed-in-user', email: 'account@example.test', displayName: 'Test User',
    emailVerified: true, getIdToken: async () => 'synthetic-token',
  };
  const credential = { user };
  const auth = {
    currentUser: { uid: currentUid, delete: async () => { calls.delete++; } },
    signOut: async () => { calls.signOut++; },
  };
  const fixture = {
    google: [() => {}, withCredential ? credential : undefined, false, undefined],
    mutation: [async (request) => { calls.upsert.push(request); }, result],
    messages: [], effects: [],
  };
  globalThis.__signupFixture = fixture;
  const value = useCreateUser(auth);
  return { calls, credential, value, messages: fixture.messages, flush: async () => {
    for (const effect of fixture.effects) effect();
    await new Promise((resolve) => setImmediate(resolve));
  } };
}

test('account reconciliation conflict never deletes the Firebase identity or signals a successful signup', async () => {
  const run = renderSignup({ isError: true, error: { status: 409, data: null } });
  await run.flush();
  assert.equal(run.calls.delete, 0);
  assert.equal(run.calls.signOut, 1);
  assert.equal(run.value[2], undefined);
  assert.match(run.messages.at(-1), /account needs review/i);
});

test('an ambiguous signup response never deletes the identity or signs out a different account', async () => {
  const run = renderSignup({ isError: true, error: { status: 503 } }, { currentUid: 'different-user' });
  await run.flush();
  assert.equal(run.calls.delete, 0);
  assert.equal(run.calls.signOut, 0);
  assert.match(run.messages.at(-1), /try again/i);
});

test('a successful backend signup exposes the credential without destructive cleanup', async () => {
  const run = renderSignup({ isSuccess: true, data: { email: 'account@example.test' } });
  await run.flush();
  assert.equal(run.value[2], run.credential);
  assert.equal(run.value[7], true);
  assert.equal(run.calls.delete, 0);
  assert.equal(run.calls.signOut, 0);
  assert.equal(run.calls.upsert[0].providerId, 'signed-in-user');
});

test('a pending backend signup does not expose a credential to redirecting callers', () => {
  const run = renderSignup({ isLoading: true, isSuccess: false });
  assert.equal(run.value[2], undefined);
  assert.equal(run.value[4], true);
});
