const fs = require('node:fs');
const path = require('node:path');
const { withDangerousMod } = require('@expo/config-plugins');

// expo-location 19.0.8 stores the duplicate filter in a companion object.
// TaskService creates a separate LocationTaskConsumer for each registered task.
function isolateLocationTimestamps(source) {
  const match = /^(    private var sLastTimestamp: Long = 0)\r?\n/gm;
  const anchor = '  private var mLastReportedLocation: Location? = null';
  const field = '  private var lastTaskTimestamp: Long = 0';
  if (!source.includes('sLastTimestamp') && source.includes(field) &&
      source.includes('if (timestamp > lastTaskTimestamp)') && source.includes('lastTaskTimestamp = timestamp')) return source;
  if (Array.from(source.matchAll(match)).length !== 1 || source.split(anchor).length !== 2 ||
      source.split('sLastTimestamp').length !== 4 || !source.includes('if (timestamp > sLastTimestamp)') ||
      !source.includes('sLastTimestamp = timestamp')) throw new Error('Review Android expo-location task timestamp handling.');
  const newline = source.includes('\r\n') ? '\r\n' : '\n';
  return source.replace(match, '').replace(anchor, field + newline + anchor).replaceAll('sLastTimestamp', 'lastTaskTimestamp');
}

module.exports = function withIndependentLocationTasks(config) {
  return withDangerousMod(config, ['android', async mod => {
    const pkg = require.resolve('expo-location/package.json', { paths: [mod.modRequest.projectRoot] });
    const file = path.join(path.dirname(pkg), 'android/src/main/java/expo/modules/location/taskConsumers/LocationTaskConsumer.kt');
    const source = fs.readFileSync(file, 'utf8');
    const updated = isolateLocationTimestamps(source);
    if (source !== updated) fs.writeFileSync(file, updated);
    return mod;
  }]);
};
module.exports.isolateLocationTimestamps = isolateLocationTimestamps;
