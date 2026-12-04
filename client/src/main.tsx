import { createRoot } from 'react-dom/client'
import App from './App'
import './styles.css'

// 刻意不包 StrictMode：
// ProseMirror 的 EditorView 不是幂等实例，StrictMode 双执行 effect 会让
// 两个 View 绑定同一个 Y.Doc，现象是内容被插入两遍。
createRoot(document.getElementById('root')!).render(<App />)
