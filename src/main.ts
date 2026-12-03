import { createApp } from 'vue'
import App from './App.vue'

import './model/settings'
import { init } from './model/store'

init().then(() => createApp(App).mount('#app'))
