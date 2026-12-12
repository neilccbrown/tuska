import { createApp } from 'vue'
import App from './App.vue'
import SignIn from './components/SignIn.vue'
import './vdu.css'

import './model/settings'
import { init } from './model/store'
import { signInNeeded } from './model/signIn'
import { installTooltips } from './tooltip'

installTooltips()

// In remote mode the backend answers nothing until the user has signed in, so the app (which loads its state from it) waits.
signInNeeded().then((needed) => needed ? createApp(SignIn).mount('#app') : init().then(() => createApp(App).mount('#app')))
