import { createApp } from 'vue'
import App from './App.vue'
import './vdu.css'

import './model/settings'
import { init } from './model/store'
import { installTooltips } from './tooltip'

installTooltips()

init().then(() => createApp(App).mount('#app'))
