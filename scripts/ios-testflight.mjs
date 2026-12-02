#!/usr/bin/env node
// Builds the iPhone app and uploads it to App Store Connect for TestFlight.
//
//   npm run testflight
//
// Needs the paid Apple Developer Program team set in the project
// (DEVELOPMENT_TEAM), Xcode signed in to that account, and the app created in
// App Store Connect with bundle id uk.co.silentj.giggabike. Signing is automatic.
//
// The build number is the number of commits, so every upload is higher than
// the last; the version shown in TestFlight is MARKETING_VERSION (1.0).
// Ported from Farmyard Rally (hay-roller/scripts/ios-testflight.js).
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const IOS = path.join(ROOT, 'ios', 'App');
const OUT = path.join(IOS, 'build');
const run = (cmd) => execSync(cmd, { cwd: ROOT, stdio: 'inherit' });
const read = (cmd) => execSync(cmd, { cwd: ROOT }).toString().trim();

const pbx = fs.readFileSync(path.join(IOS, 'App.xcodeproj', 'project.pbxproj'), 'utf8');
const team = process.env.TEAM || (pbx.match(/DEVELOPMENT_TEAM = (\w+);/) || [])[1];
if (!team) {
  console.error('No development team set. In Xcode: App target → Signing & Capabilities → Team.');
  process.exit(1);
}

const build = process.env.BUILD || read('git rev-list --count HEAD');
console.log(`Building for TestFlight: team ${team}, build ${build}`);

run('npm run ios:sync');

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
const archive = path.join(OUT, 'Giggabike.xcarchive');
run(
  `xcodebuild -project ios/App/App.xcodeproj -scheme App -configuration Release ` +
    `-destination generic/platform=iOS -archivePath "${archive}" ` +
    `-allowProvisioningUpdates DEVELOPMENT_TEAM=${team} CURRENT_PROJECT_VERSION=${build} archive`,
);

// Upload straight to App Store Connect (it shows in TestFlight once Apple has
// processed it, usually 5–30 minutes).
const options = path.join(OUT, 'ExportOptions.plist');
fs.writeFileSync(options, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>method</key>
  <string>app-store-connect</string>
  <key>destination</key>
  <string>upload</string>
  <key>teamID</key>
  <string>${team}</string>
  <key>signingStyle</key>
  <string>automatic</string>
  <key>manageAppVersionAndBuildNumber</key>
  <false/>
</dict>
</plist>
`);
run(
  `xcodebuild -exportArchive -archivePath "${archive}" -exportOptionsPlist "${options}" ` +
    `-exportPath "${path.join(OUT, 'export')}" -allowProvisioningUpdates`,
);
console.log(`Uploaded build ${build}. It appears in TestFlight once App Store Connect has processed it.`);
