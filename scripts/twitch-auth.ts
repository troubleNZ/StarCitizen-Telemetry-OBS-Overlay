// The device-code flow that produces data/twitch-auth.json at 0600.
//
// Dormant plumbing (§15-14): there is no chat layer, so nothing reads that file. It is kept because
// the flow works and because it is the piece a future chat layer would need — running this script is
// the only way to get a Twitch token without ever putting one in .env or argv.
//
//   npm run auth
//
// Needs TWITCH_CLIENT_ID in .env (a Public Twitch app registered while logged in as the account you
// want to authorize). TWITCH_CLIENT_SECRET may stay blank: the device flow works without one.
import { readConfig } from '../src/config.ts';
import {
  pollDeviceToken,
  requestDeviceCode,
  saveAuth,
  validateAccessToken,
  type AuthData,
} from '../src/twitch/auth.ts';

const SCOPES = ['chat:read', 'chat:edit'];

async function main(): Promise<void> {
  const config = readConfig();
  const clientId = config.twitchClientId;
  const clientSecret = config.twitchClientSecret === '' ? undefined : config.twitchClientSecret;
  const authPath = `${config.dataDir}/twitch-auth.json`;

  if (clientId === '') {
    console.error('TWITCH_CLIENT_ID is missing. Register a Public Twitch app while logged in as the account you want to authorize, then add the Client ID to .env.');
    process.exitCode = 1;
    return;
  }

  console.log('Requesting a Twitch device code...');
  const device = await requestDeviceCode(clientId, SCOPES);
  console.log('');
  console.log(`1. Open: ${device.verificationUri}`);
  console.log(`2. Enter code: ${device.userCode}`);
  console.log('3. Authorize the scopes you actually need. Nothing here is read by the overlay yet.');
  console.log('');
  console.log(`Waiting for authorization (code expires in ${Math.round(device.expiresIn / 60)} min)...`);

  const token = await pollDeviceToken(
    clientId,
    device.deviceCode,
    device.interval * 1000,
    device.expiresIn * 1000,
    clientSecret,
  );

  if (token.refreshToken === '') {
    throw new Error('Twitch did not return a refresh token. Revoke the app access and try again.');
  }

  const now = Date.now();
  const auth: AuthData = {
    clientId,
    accessToken: token.accessToken,
    refreshToken: token.refreshToken,
    scopes: token.scopes.length > 0 ? token.scopes : SCOPES,
    obtainedAt: now,
    expiresAt: now + token.expiresIn * 1000,
  };

  saveAuth(authPath, auth);

  const validation = await validateAccessToken(auth.accessToken);
  if (validation) {
    auth.login = validation.login;
    auth.userId = validation.userId;
    if (validation.scopes.length > 0) auth.scopes = validation.scopes;
  }
  saveAuth(authPath, auth);

  console.log('Authorized!');
  if (validation) {
    console.log(`Account: ${validation.login}`);
    console.log(`Scopes: ${validation.scopes.join(' ') || auth.scopes.join(' ')}`);
  } else {
    console.log('Token saved, but validation did not respond. It is validated on the next run.');
  }
  console.log(`Auth saved to ${authPath} (mode 0600). Nothing in src/ or public/ reads it yet.`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
