import '@fontsource-variable/inter'
import '@fontsource-variable/inter-tight'
import './ui/styles.css'
import { Bootstrap } from './app'
import { installTheme } from './ui/theme'

installTheme()
const root = document.getElementById('app')
if (root) void new Bootstrap(root).start()
