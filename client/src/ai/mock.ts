/**
 * P1 的本地模拟模型。
 *
 * 真实模型接进来之前，用确定性的文本变换保持「可演示、可测试」：
 * 输入同样的内容永远得到同样的输出，界面上的「本地模拟」标签负责说明来源。
 * 所有函数都不发网络请求，接入 provider 时把 mockReply / mockChat 换成远程调用即可。
 */

export type SlashCommandId =
  | 'continue'
  | 'rewrite'
  | 'shorten'
  | 'expand'
  | 'tone'
  | 'summary'

export interface SlashCommand {
  id: SlashCommandId
  label: string
  hint: string
  /** 斜杠后面输入的过滤词，空格分隔 */
  keywords: string
  /** true = 替换当前段落；false = 在光标处插入 */
  replace: boolean
}

export const SLASH_COMMANDS: SlashCommand[] = [
  {
    id: 'continue',
    label: '续写',
    hint: '接着当前段落往下写',
    keywords: '续写 继续 往下 接着',
    replace: false,
  },
  {
    id: 'rewrite',
    label: '改写',
    hint: '换一种说法重写这段',
    keywords: '改写 重写 换说法 润色',
    replace: true,
  },
  {
    id: 'shorten',
    label: '缩短',
    hint: '压缩成更短的一段',
    keywords: '缩短 精简 压缩 简短',
    replace: true,
  },
  {
    id: 'expand',
    label: '扩写',
    hint: '补充细节，把这段展开',
    keywords: '扩写 展开 补充 细节',
    replace: true,
  },
  {
    id: 'tone',
    label: '调整语气',
    hint: '改得更书面、更克制',
    keywords: '语气 正式 书面 克制',
    replace: true,
  },
  {
    id: 'summary',
    label: '总结',
    hint: '提炼成几条要点',
    keywords: '总结 要点 提炼 归纳',
    replace: true,
  },
]

export function sleep(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms))
}

/** 按 2 个字一块往外吐，模拟流式输出；abort 后立刻停下且不报错 */
export async function streamMock(
  text: string,
  onDelta: (chunk: string) => void,
  signal?: AbortSignal,
) {
  const size = 2
  for (let i = 0; i < text.length; i += size) {
    if (signal?.aborted) return
    await sleep(26)
    if (signal?.aborted) return
    onDelta(text.slice(i, i + size))
  }
}

function sentences(text: string) {
  return text
    .split(/(?<=[。！？!?；;])/)
    .map((s) => s.trim())
    .filter(Boolean)
}

function clip(text: string, max: number) {
  return text.length > max ? `${text.slice(0, max)}…` : text
}

const FALLBACK = '这里还没有可以处理的文字，先写一句想表达的内容吧。'

export function mockReply(cmd: SlashCommandId, source: string): string {
  const text = source.trim()
  if (!text) return FALLBACK

  switch (cmd) {
    case 'continue':
      return `${text.replace(/[。！？!?；;]$/, '')}。接下来把这条链路拆成可复用的步骤，并为每一步补上检查项，换个人来做也不会走样。`
    case 'rewrite':
      return `简单来说，${text
        .replace(/^我们/, '团队')
        .replace(/^其实/, '')
        .replace(/\s+/g, ' ')
        .trim()}`
    case 'shorten':
      return clip(sentences(text)[0] ?? text, 48)
    case 'expand':
      return `${text.replace(/[。！？!?]$/, '')}。具体可以分三步：先明确范围和边界，再把过程拆成可执行的步骤，最后约定验收标准与负责人。`
    case 'tone':
      return text
        .replace(/其实/g, '事实上')
        .replace(/我觉得/g, '建议')
        .replace(/挺/g, '较为')
        .replace(/一下/g, '')
        .replace(/吧([。！？])/g, '$1')
    case 'summary': {
      const list = sentences(text).slice(0, 3)
      const marks = ['①', '②', '③']
      return `要点：${list.map((s, i) => `${marks[i]}${s.replace(/[。；;]$/, '')}`).join('  ')}`
    }
    default:
      return text
  }
}

/**
 * 侧栏对话的模拟回复：引用问题和上下文长度，让人一眼看出「读到了什么」，
 * 同时明确标注这是本地示例，避免被当成真实模型输出。
 */
export function mockChat(question: string, context: string, title: string): string {
  const q = question.trim() || '（空问题）'
  const name = title.trim() || '未命名文档'
  const hasContext = context.trim().length > 0
  const excerpt = hasContext ? clip(context.trim().replace(/\s+/g, ' '), 36) : ''

  const lines = [
    `关于「${q}」，先给一个可以落地的思路：`,
    `1. 当前文档《${name}》${hasContext ? `里相关的内容是「${excerpt}」` : '还没有可参考的选中内容'}`,
    '2. 建议先把结论写成一句可判断真假的话，再补两到三条依据',
    '3. 如果这段需要给更多人看，可以让我把它整理成要点或表格',
    '',
    '（本地模拟回复：接入模型后会基于文档内容作答）',
  ]
  return lines.join('\n')
}
