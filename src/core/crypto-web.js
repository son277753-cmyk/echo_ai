'use strict';
/** Password hashing and tokens for the packaged apps (WebCrypto, PBKDF2-SHA256). */

const ITERATIONS = 210000;
const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const unhex = (s) => new Uint8Array(s.match(/../g).map((h) => parseInt(h, 16)));

async function pbkdf2(password, salt, iterations) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256));
}

module.exports = {
  async hashPassword(password) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    return `pbkdf2$${ITERATIONS}$${hex(salt)}$${await pbkdf2(password, salt, ITERATIONS)}`;
  },
  async verifyPassword(password, stored) {
    const [scheme, iter, saltHex, hashHex] = String(stored).split('$');
    if (scheme !== 'pbkdf2' || !saltHex || !hashHex) return false;
    const actual = await pbkdf2(password, unhex(saltHex), Number(iter));
    let diff = actual.length ^ hashHex.length;
    for (let i = 0; i < actual.length; i++) diff |= actual.charCodeAt(i) ^ hashHex.charCodeAt(i);
    return diff === 0;
  },
  randomToken() {
    return hex(crypto.getRandomValues(new Uint8Array(32)));
  },
  async sha256(s) {
    return hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));
  },
};
