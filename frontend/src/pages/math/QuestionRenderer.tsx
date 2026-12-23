import katex from 'katex'
import 'katex/dist/katex.min.css'
import { img, type QuestionDocument } from '../../api/math'

export function Formula({ value }: { value: string }) {
  const tex = value
    .replace(/(?<![\\\w])(\d+)\/(\d+)(?![\w}])/g, '\\frac{$1}{$2}')
    .replace(/×/g, '\\times ')
    .replace(/÷/g, '\\div ')
  return (
    <span
      dangerouslySetInnerHTML={{
        __html: katex.renderToString(tex, {
          throwOnError: false,
          trust: false,
          maxExpand: 150,
          maxSize: 16,
          strict: 'ignore',
        }),
      }}
    />
  )
}
export function QuestionRenderer({
  doc,
  values,
  change,
}: {
  doc: QuestionDocument
  values?: Record<string, string>
  change?: (id: string, value: string) => void
}) {
  let index = 0
  return (
    <div className="question-doc">
      {doc.blocks.map((b, i) =>
        b.kind === 'image' ? (
          <img className="doc-figure" key={i} src={img(b.assetId)} alt="已保存的题目配图" />
        ) : (
          <div key={i} className={'doc-' + b.kind}>
            {b.nodes.map((n, j) =>
              n.kind === 'blank' ? (
                change ? (
                  <input
                    key={n.blankId}
                    className="blank"
                    aria-label={'填空 ' + ++index}
                    placeholder="?"
                    maxLength={180}
                    value={values?.[n.blankId] ?? ''}
                    onChange={(e) => change(n.blankId, e.target.value)}
                  />
                ) : (
                  <span className="blank" key={j}>
                    　?　
                  </span>
                )
              ) : n.kind === 'latex' ? (
                <Formula key={j} value={n.value} />
              ) : (
                <span key={j}>{n.value}</span>
              ),
            )}
          </div>
        ),
      )}
    </div>
  )
}
