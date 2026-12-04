import { useEffect } from 'react'
import { EditorContent, useEditor } from '@tiptap/react'
import type { Editor } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import Collaboration from '@tiptap/extension-collaboration'
import CollaborationCursor from '@tiptap/extension-collaboration-cursor'
import Placeholder from '@tiptap/extension-placeholder'
import type { CollabSession } from '../collab'

interface Props {
  session: CollabSession
  /** 把编辑器实例交给外层：大纲、顶栏格式面板都要读同一个 view */
  onReady: (editor: Editor | null) => void
}

/**
 * 富文本文档（doc 类型）的编辑器。
 *
 * 之所以做成组件而不是 App 里的 hook：现在有多种文档类型，
 * App 会按类型条件渲染。useEditor 是 hook，不能条件调用；
 * 把「创建编辑器」收进只服务于富文本的组件里，hook 规则自然满足。
 * 实例再通过 onReady 交出去，供大纲与格式面板使用。
 */
export function RichDocEditor({ session, onReady }: Props) {
  const { doc, provider, identity } = session

  const editor = useEditor(
    {
      extensions: [
        // history 必须关掉：撤销栈由 Yjs 的 yUndoPlugin 接管，
        // 否则本地 history 会与协同产生的远端变更打架。
        StarterKit.configure({ history: false }),
        Placeholder.configure({
          placeholder: '开始输入…再打开一个窗口访问同一篇文档，就能看到对方的光标',
        }),
        // 把 Y.Doc 的 XmlFragment 绑定为编辑器文档
        Collaboration.configure({ document: doc }),
        // 远程光标与选区，走 awareness 通道
        CollaborationCursor.configure({ provider, user: identity }),
      ],
      editorProps: {
        attributes: {
          class: 'doc-prose',
          spellcheck: 'false',
        },
      },
    },
    [doc, provider],
  )

  useEffect(() => {
    onReady(editor)
    // 卸载时不能同步回调父组件：那会在 React 的 commit 阶段触发 setState，
    // 打断本次 DOM 删除，抛出 removeChild NotFoundError（切换文档类型时必现）。
    // 父组件在自己的 effect 里按 docId/docType 清空引用即可。
  }, [editor, onReady])

  return (
    <div className="editor-shell" data-doc-type="doc">
      <EditorContent editor={editor} className="editor-content" />
    </div>
  )
}
