import { createApp } from 'vue'
import { createPinia } from 'pinia'
import '@fontsource/ibm-plex-mono/400.css'
import '@fontsource/ibm-plex-mono/500.css'
import '@fontsource/ibm-plex-mono/600.css'
import './ui/styles/base.css'
import App from './App.vue'
import { router } from './router'

import { watchUpdates } from './update'
watchUpdates()
const app = createApp(App)
app.use(createPinia())
app.use(router)
app.mount('#app')
