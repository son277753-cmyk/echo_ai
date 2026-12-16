'use strict';
/*
 * Entry point for the packaged apps (Android and desktop). Runs the same API
 * core as the server, in-process, with data kept on the device.
 * Bundled by scripts/build-app.js into dist/app/local-api.js.
 */
const { createApi } = require('../src/core/api');
const { createLocalStore } = require('../src/core/local-store');
const webCrypto = require('../src/core/crypto-web');

window.EchoLocal = createApi({ store: createLocalStore(window.localStorage), crypto: webCrypto });
