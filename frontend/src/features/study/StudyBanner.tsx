import type { ReactNode } from 'react'

interface Props {
  title: string
  description: string
  children?: ReactNode
}

export function StudyBanner({ title, description, children }: Props) {
  return (
    <div className="banner">
      <h1>{title}</h1>
      <p>{description}</p>
      {children}
    </div>
  )
}
