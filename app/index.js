import { AppRegistry } from 'react-native';
import { registerRootComponent } from 'expo';
import App from './src/App';
import { KEEP_ALIVE_TASK } from './modules/homecam-watch';

// While HomeCam watches in the background (another app on screen), the native service keeps this
// task open: React Native only runs JS timers in the background while a task is active.
AppRegistry.registerHeadlessTask(KEEP_ALIVE_TASK, () => () => new Promise(() => {}));

registerRootComponent(App);
