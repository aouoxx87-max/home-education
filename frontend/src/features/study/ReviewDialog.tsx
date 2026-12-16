import { useState } from 'react'
import { Check, Lightbulb, PartyPopper } from 'lucide-react'
import { Dialog } from '../../components/dialog'
import type { Question } from './lessons'
import './review.css'

interface ReviewProps {
  question: Question
  onCorrect: (question: Question) => void
  onClose: () => void
}

export function ReviewDialog({ question, onCorrect, onClose }: ReviewProps) {
  const [choice, setChoice] = useState('')
  const correct = question.mastered || choice === question.answer

  function choose(option: string) {
    setChoice(option)
    if (option === question.answer) onCorrect(question)
  }

  return (
    <Dialog title={question.mastered ? '题目解析' : '错题订正'} onClose={onClose}>
      <p className="prompt">{question.prompt}</p>
      <div className="answers">
        {question.options.map((option, index) => {
          const right = correct && option === question.answer
          return (
            <button key={option} disabled={correct} onClick={() => choose(option)}
              className={right ? 'right' : choice === option ? 'wrong' : ''}>
              <span>{'ABC'[index]}</span>{option}{right && <Check size={20} />}
            </button>
          )
        })}
      </div>
      <div aria-live="polite">
        {correct ? (
          <div className="feedback">
            {question.mastered ? <h3><Lightbulb size={19} />解题思路</h3> :
              <h3><PartyPopper size={19} />答对啦，又掌握了一道题！</h3>}
            <p>{question.explanation}</p>
          </div>
        ) : choice && <p className="hint">差一点！读一读题目，再选一次吧。</p>}
      </div>
      {correct && <button className="primary" onClick={onClose}>完成</button>}
    </Dialog>
  )
}
