import { createApp } from 'vue'
import ChatDemo from './ChatDemo.vue'
import ChatDemoGallery from './ChatDemoGallery.vue'
import '../../../../client/theme.css'
import '../theme.css'
createApp(
  new URLSearchParams(location.search).has('demo')
    ? ChatDemoGallery
    : ChatDemo,
).mount('#app')
