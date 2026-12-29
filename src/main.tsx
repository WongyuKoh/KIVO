import { createRoot } from 'react-dom/client'
import '@fontsource-variable/noto-sans-kr'
import './style.css'
import { App } from './App'
import { NotionView } from './Spaces'
import { installAppLinkHandler } from './platform'
installAppLinkHandler()
const Root = new URLSearchParams(location.search).has('notion') ? NotionView : App
createRoot(document.getElementById('root')!).render(<Root />)
