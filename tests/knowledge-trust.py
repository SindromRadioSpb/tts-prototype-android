"""Run python -B tests/knowledge-trust.py. Only disposable fixtures and WebCrypto keys."""
from concurrent.futures import ThreadPoolExecutor
import contextlib
import hashlib
import http.client
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'tools' / 'knowledge-local'))
import bridge

# Independent browser-compatible signer: private keys are non-extractable and
# exist only inside this subprocess. Nothing real is signed, printed or stored.
SIGNER = """
import { webcrypto } from 'node:crypto';
import { createInterface } from 'node:readline';
const subtle = webcrypto.subtle;
const keys = await Promise.all([0, 1].map(() => subtle.generateKey(
  {name:'ECDSA', namedCurve:'P-256'}, false, ['sign','verify'])));
const encode = bytes => Buffer.from(bytes).toString('base64url');
console.log(JSON.stringify(await Promise.all(keys.map(async k =>
  encode(await subtle.exportKey('spki', k.publicKey))))));
for await (const line of createInterface({input:process.stdin})) {
  const { message, id } = JSON.parse(line);
  const signature = await subtle.sign({name:'ECDSA', hash:'SHA-256'},
    keys[id].privateKey, new TextEncoder().encode(message));
  console.log(encode(signature));
}
"""


class Trust(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.signer = subprocess.Popen(['node', '--input-type=module', '-e', SIGNER],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True,
            creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
        cls.addClassCleanup(cls.close_signer)
        cls.public_keys = json.loads(cls.signer.stdout.readline())

    @classmethod
    def close_signer(cls):
        cls.signer.stdin.close()
        cls.signer.wait(timeout=10)
        cls.signer.stdout.close()

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.now = 1000.0
        self.access = self.restart()
        self.owner = 'synthetic-owner'
        self.account = {'owner': self.owner}

    def restart(self):
        return bridge.Access(self.root, lambda: self.now)

    def pair(self, key=0):
        reply = self.access.authorize('pair', dict(self.account, code=self.access.code,
                                                  publicKey=self.public_keys[key]), '')
        self.assertEqual(reply['expiresIn'], 600)
        self.assertRegex(reply['profileId'], '^[a-f0-9]{32}$')
        self.assertRegex(reply['deviceId'], '^[a-f0-9]{32}$')
        self.identity = dict(self.account, profileId=reply['profileId'], deviceId=reply['deviceId'])
        return 'Bearer ' + reply['token']

    def proof(self, key=0):
        challenge = self.access.authorize('challenge', self.identity, '')['challenge']
        self.assertRegex(challenge, '^LinguistPro-Knowledge-v1:[0-9a-f]{32}:[0-9a-f]{32}:[0-9a-f]{64}:[a-zA-Z0-9_-]{43}$')
        self.signer.stdin.write(json.dumps(dict(message=challenge, id=key)) + '\n')
        self.signer.stdin.flush()
        signature = self.signer.stdout.readline().strip()
        return dict(self.identity, challenge=challenge, signature=signature)

    def test_restart_no_credentials_or_private_text_on_disk(self):
        code = self.access.code
        bearer = self.pair()
        old = self.proof()
        path = self.root / 'paired-account.json'
        self.assertEqual(list(self.root.iterdir()), [path])
        record = path.read_text(encoding='utf8')
        for private in [code, self.owner, bearer.split()[1], old['signature'], old['challenge']]:
            self.assertNotIn(private, record)
        self.assertEqual(json.loads(record)['publicKey'], self.public_keys[0])
        self.access = self.restart()
        self.assertFalse(self.access.code)
        with self.assertRaisesRegex(bridge.Denied, 'expired'):
            self.access.authorize('status', self.account, bearer)
        with self.assertRaisesRegex(bridge.Denied, 'challenge'):
            self.access.authorize('reconnect', old, '')
        reply = self.access.authorize('reconnect', self.proof(), '')
        self.assertEqual(reply['expiresIn'], 600)
        self.assertIsNone(self.access.authorize('status', self.account, 'Bearer ' + reply['token']))
        self.assertEqual(path.read_text(encoding='utf8'), record)

    def test_independent_tabs_and_per_lease_logout(self):
        first = self.pair()
        requests = [self.proof() for _ in range(4)]
        self.assertEqual(len({r['challenge'] for r in requests}), 4)
        with ThreadPoolExecutor(max_workers=4) as pool:
            tokens = list(pool.map(lambda q: self.access.authorize('reconnect', q, '')['token'], requests))
        self.assertEqual(len(set(tokens)), 4)
        self.access.authorize('end-session', self.account, first)
        with self.assertRaisesRegex(bridge.Denied, 'expired'):
            self.access.authorize('status', self.account, first)
        self.now += 599
        for token in tokens:
            self.assertIsNone(self.access.authorize('status', self.account, 'Bearer ' + token))
        self.now += 1
        with self.assertRaisesRegex(bridge.Denied, 'expired'):
            self.access.authorize('status', self.account, 'Bearer ' + tokens[0])
        self.assertIn('token', self.access.authorize('reconnect', self.proof(), ''))

    def test_single_use_expiry_and_invalid_proof(self):
        self.pair()
        request = self.proof()
        self.access.authorize('reconnect', request, '')
        with self.assertRaisesRegex(bridge.Denied, 'challenge'):
            self.access.authorize('reconnect', request, '')
        request = self.proof()
        self.now += 45
        with self.assertRaisesRegex(bridge.Denied, 'challenge'):
            self.access.authorize('reconnect', request, '')
        invalid = self.proof(1)
        with self.assertRaisesRegex(bridge.Denied, 'challenge'):
            self.access.authorize('reconnect', invalid, '')
        self.assertNotIn(invalid['challenge'], self.access.challenges)
        request = self.proof()
        with self.assertRaisesRegex(bridge.Denied, 'challenge'):
            self.access.authorize('reconnect', dict(request, signature=''), '')
        with self.assertRaisesRegex(bridge.Denied, 'challenge'):
            self.access.authorize('reconnect', request, '')

    def test_concurrent_replay_only_one_result(self):
        self.pair()
        proof = self.proof()
        def reconnect(_):
            try:
                self.access.authorize('reconnect', proof, '')
                return 'ok'
            except bridge.Denied as denied:
                return denied.code
        with ThreadPoolExecutor(max_workers=3) as pool:
            outcomes = list(pool.map(reconnect, range(3)))
        self.assertCountEqual(outcomes, ['ok', 'challenge', 'challenge'])

    def test_revoke_during_verification_rechecks_binding(self):
        self.pair()
        request = self.proof()
        def revoke(*_):
            self.access.revoke_all()
            return True
        with patch('bridge.check_proof', side_effect=revoke):
            with self.assertRaisesRegex(bridge.Denied, 'revoked'):
                self.access.authorize('reconnect', request, '')
        self.assertFalse(self.access.sessions)

    def test_renewal_replaces_old_trust_and_nonces_but_not_account(self):
        token = self.pair()
        old = self.proof()
        code = self.access.issue()
        self.assertFalse(self.access.challenges)
        self.assertFalse(self.access.sessions)
        with self.assertRaisesRegex(bridge.Denied, 'expired'):
            self.access.authorize('status', self.account, token)
        with self.assertRaisesRegex(bridge.Denied, 'account'):
            self.access.authorize('pair', dict(owner='different', code=code, publicKey=self.public_keys[1]), '')
        with self.assertRaisesRegex(bridge.Denied, 'revoked'):
            self.access.authorize('pair', dict(self.account, code=code), '')
        self.pair(1)
        self.assertNotEqual(old['deviceId'], self.identity['deviceId'])
        self.assertEqual(old['profileId'], self.identity['profileId'])
        with self.assertRaisesRegex(bridge.Denied, 'revoked'):
            self.access.authorize('reconnect', old, '')
        self.assertIn('token', self.access.authorize('reconnect', self.proof(1), ''))

    def test_previous_installation_migrates_without_rebinding(self):
        path = self.root / 'paired-account.json'
        digest = hashlib.sha256(('LinguistPro library/' + self.owner).encode()).hexdigest()
        path.write_text(json.dumps({'account': digest}), encoding='utf8')
        self.access = self.restart()
        with self.assertRaisesRegex(bridge.Denied, 'account'):
            self.access.authorize('pair', {'owner': 'other', 'code': self.access.code, 'publicKey': self.public_keys[0]}, '')
        legacy = self.access.authorize('pair', dict(self.account, code=self.access.code), '')
        self.assertNotIn('deviceId', legacy)
        self.access = self.restart()
        self.assertTrue(self.access.code)
        self.pair()
        self.assertEqual(json.loads(path.read_text())['account'], digest)
        self.access.revoke_all()
        self.assertFalse(self.access.code)
        self.access = self.restart()
        with self.assertRaisesRegex(bridge.Denied, 'revoked'):
            self.access.authorize('challenge', self.identity, '')
        with self.assertRaisesRegex(bridge.Denied, 'revoked'):
            self.access.authorize('pair', dict(self.account, code=self.access.code), '')

    def test_refuse_malformed_public_keys_or_saved_binding(self):
        for key in [self.public_keys[0] + '=', 'A' * 122, [], None]:
            with self.assertRaisesRegex(ValueError, 'invalid'):
                self.access.authorize('pair', dict(self.account, publicKey=key, code=self.access.code), '')
        self.assertFalse(self.access.sessions)
        self.assertFalse(self.access.owner_path.exists())
        self.access.owner_path.write_text('{"account":"invalid"}')
        with self.assertRaisesRegex(RuntimeError, 'invalid-pairing-state'):
            self.restart()

    def test_http_status_codes_and_no_pause_collision(self):
        ops = Mock(return_value={})
        server = bridge.Bridge(SimpleNamespace(access=self.access, operate=ops, engine=Mock()), 0)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)

        def request(action, data, token='', origin=bridge.PRODUCTION):
            with contextlib.closing(http.client.HTTPConnection('127.0.0.1', server.server_port, timeout=10)) as conn:
                headers = {'Content-Type': 'application/json', 'Origin': origin}
                if token:
                    headers['Authorization'] = token
                conn.request('POST', '/v1/' + action, json.dumps(data), headers)
                r = conn.getresponse()
                self.assertEqual(r.getheader('Cache-Control'), 'private, no-store')
                return r.status, json.loads(r.read())

        def denial(action, data, status, error, **kwargs):
            self.assertEqual(request(action, data, **kwargs), (status, {'ok': False, 'error': error}))

        pair = dict(self.account, code=self.access.code, publicKey=self.public_keys[0])
        denial('pair', pair, 403, 'access', origin='https://other.invalid')
        code, result = request('pair', pair)
        self.assertEqual(code, 200)
        token = 'Bearer ' + result['token']
        self.identity = dict(self.account, profileId=result['profileId'], deviceId=result['deviceId'])
        denial('pair', pair, 401, 'pair')
        denial('challenge', dict(self.identity, owner='different'), 401, 'account')
        denial('challenge', dict(self.identity, profileId='other-profile'), 409, 'profile')
        denial('challenge', dict(self.identity, deviceId='other-device'), 401, 'revoked')
        denial('challenge', self.identity, 403, 'access', origin='https://other.invalid')
        self.assertEqual(request('challenge', self.identity)[0], 200)
        valid = self.proof()
        reply = request('reconnect', valid)
        self.assertEqual(reply[0], 200)
        new = 'Bearer ' + reply[1]['token']
        denial('reconnect', valid, 401, 'challenge')
        ops.assert_not_called()
        self.assertEqual(request('resume', self.account, token=token)[0], 200)
        ops.assert_called_once_with('resume', self.account)
        self.assertEqual(request('end-session', self.account, token=token)[0], 200)
        denial('status', self.account, 401, 'expired', token=token)
        self.assertEqual(request('unpair', self.account, token=new)[0], 200)
        denial('status', self.account, 401, 'expired', token=new)
        denial('challenge', self.identity, 401, 'revoked')

        self.access.issue()
        session = self.pair()
        def revoke_during_read(*_):
            self.access.revoke_all()
            return {'text': 'must not be sent after revocation'}
        ops.side_effect = revoke_during_read
        denial('search', self.account, 401, 'expired', token=session)


if __name__ == '__main__':
    unittest.main()
