import type { ChatMsg, ChatSummary } from './ai-chat'
import type { ExamSession } from './exam-paper'

// Markdown for the study library's PDF downloads (rendered by pdf.ts).

const letter = (i: number) => String.fromCharCode(65 + i)
const quote = (s: string) => s.replace(/\s+/g, ' ').trim()

/** A whole Jara AI chat: each question, then its answer. */
export function chatMarkdown(chat: ChatSummary, messages: ChatMsg[]): string {
  return messages.map((m) => m.role === 'user' ? `> **You asked:** ${quote(m.content)}` : m.content).join('\n\n---\n\n') || `# ${chat.title}`
}

/** A practice paper. Answers and explanations are included only once the student has finished it. */
export function examMarkdown(s: ExamSession): string {
  const total = s.questions.length
  const out = [`# ${s.title}`]
  if (s.submitted && s.score != null) out.push(`**Score:** ${s.score} out of ${total} (${Math.round(s.score / total * 100)}%)`)
  else out.push(`${total} questions. Choose one answer for each. Answers and explanations are added when you finish this paper in Jara.`)
  s.questions.forEach((q, i) => {
    out.push(`## Question ${i + 1}`, `*${q.topic}*`, q.prompt.trim(), q.options.map((o, j) => `- **${letter(j)}.** ${o}`).join('\n'))
    const review = s.review?.[i]
    if (s.submitted && review) {
      const mine = s.answers[i]
      const right = mine === review.correctOption
      out.push(`**Your answer:** ${mine == null ? 'none' : letter(mine)} (${right ? 'correct' : 'incorrect'})${right ? '' : `. **Correct answer:** ${letter(review.correctOption)}`}`, `> ${quote(review.explanation)}`)
    }
  })
  return out.join('\n\n')
}
