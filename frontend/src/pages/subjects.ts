import { chinese } from './chinese'
import { english } from './english'
import { math } from './math'

export const subjects = [math, chinese, english] as const
export type Subject = typeof subjects[number]
