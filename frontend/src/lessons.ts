export const subjects = ['数学', '语文', '英语'] as const
export type Subject = typeof subjects[number]

export interface Question {
  topic: string
  prompt: string
  options: string[]
  answer: string
  explanation: string
  source: number
  mastered?: boolean
}

interface Lesson {
  title: string
  type: '最近练习' | '近期考试'
  daysAgo: number
  total: number
}

export const lessons: Lesson[] = [
  { title: '每日基础练习', type: '最近练习', daysAgo: 1, total: 10 },
  { title: '单元小测验', type: '近期考试', daysAgo: 2, total: 20 },
  { title: '周末巩固练习', type: '最近练习', daysAgo: 4, total: 10 },
  { title: '月度综合测试', type: '近期考试', daysAgo: 7, total: 25 },
]

export const questions: Record<Subject, Question[]> = {
  数学: [
    {
      topic: '混合运算', prompt: '计算：36 + 24 ÷ 6 =（　）',
      options: ['10', '40', '46'], answer: '40', source: 0,
      explanation: '先算除法，再算加法。24 ÷ 6 = 4，36 + 4 = 40。',
    },
    {
      topic: '周长', prompt: '一个长方形长 8 厘米，宽 5 厘米，它的周长是多少厘米？',
      options: ['26', '13', '40'], answer: '26', source: 0,
      explanation: '长方形有两条长和两条宽。沿着四条边走一圈，就是 (8 + 5) × 2 = 26（厘米）。',
    },
    {
      topic: '单位换算', prompt: '3 千米 50 米 =（　）米',
      options: ['350', '3500', '3050'], answer: '3050', source: 1,
      explanation: '1 千米是 1000 米。3 千米是 3000 米，加上 50 米就是 3050 米。',
    },
    {
      topic: '混合运算', prompt: '小兔有 48 根胡萝卜，送出 12 根后，剩下的平均放进 6 个篮子，每篮放几根？',
      options: ['8', '6', '10'], answer: '6', source: 1,
      explanation: '先算出还剩 48 − 12 = 36（根），再平均分成 6 份。36 ÷ 6 = 6（根）。',
    },
    {
      topic: '单位换算', prompt: '2 小时 15 分钟 =（　）分钟',
      options: ['135', '215', '75'], answer: '135', source: 2, mastered: true,
      explanation: '1 小时有 60 分钟，2 × 60 + 15 = 135（分钟）。',
    },
    {
      topic: '周长', prompt: '正方形的周长是 32 分米，它的边长是多少分米？',
      options: ['16', '4', '8'], answer: '8', source: 3, mastered: true,
      explanation: '正方形的四条边一样长，用周长除以 4。32 ÷ 4 = 8（分米）。',
    },
  ],
  语文: [
    {
      topic: '字音', prompt: '“假期”中的“假”读什么？',
      options: ['jiǎ', 'jià', 'jiā'], answer: 'jià', source: 0,
      explanation: '“假”表示休息的日子时读 jià，如放假、暑假。',
    },
    {
      topic: '词语', prompt: '选择合适的量词：一（　）弯弯的小河。',
      options: ['条', '本', '座'], answer: '条', source: 0,
      explanation: '“条”常用来形容细长的事物，例如一条河、一条路。',
    },
    {
      topic: '古诗', prompt: '“白日依山尽”的下一句是什么？',
      options: ['更上一层楼', '春眠不觉晓', '黄河入海流'], answer: '黄河入海流', source: 1,
      explanation: '王之涣《登鹳雀楼》的前两句是“白日依山尽，黄河入海流”。',
    },
    {
      topic: '词语', prompt: '“勇敢”的反义词是哪一个？',
      options: ['大胆', '胆小', '坚强'], answer: '胆小', source: 1,
      explanation: '勇敢是遇到困难不退缩，胆小是容易害怕。它们的意思相反。',
    },
    {
      topic: '字音', prompt: '“音乐”中的“乐”读什么？',
      options: ['yuè', 'lè', 'yù'], answer: 'yuè', source: 2, mastered: true,
      explanation: '表示声音、曲调时读 yuè，表示快乐时读 lè。',
    },
    {
      topic: '古诗', prompt: '“床前明月光”出自哪首诗？',
      options: ['《春晓》', '《咏鹅》', '《静夜思》'], answer: '《静夜思》', source: 3, mastered: true,
      explanation: '“床前明月光，疑是地上霜”出自李白的《静夜思》。',
    },
  ],
  英语: [
    {
      topic: '单词', prompt: '下面哪个单词表示“兔子”？',
      options: ['cat', 'rabbit', 'dog'], answer: 'rabbit', source: 0,
      explanation: 'rabbit 是兔子，cat 是小猫，dog 是小狗。',
    },
    {
      topic: '语法', prompt: 'I（　）a student.',
      options: ['am', 'is', 'are'], answer: 'am', source: 0,
      explanation: '主语是 I 时用 am。I am a student. 我是一名学生。',
    },
    {
      topic: '日常对话', prompt: '早上遇见老师，你可以怎么打招呼？',
      options: ['Good night!', 'Goodbye!', 'Good morning!'], answer: 'Good morning!', source: 1,
      explanation: 'Good morning! 表示早上好，Good night! 表示晚安。',
    },
    {
      topic: '语法', prompt: 'I have（　）apple.',
      options: ['a', 'an', 'two'], answer: 'an', source: 1,
      explanation: 'apple 以元音音素开头，表示一个苹果用 an apple。',
    },
    {
      topic: '单词', prompt: '下面哪个单词表示“黄色”？',
      options: ['yellow', 'green', 'red'], answer: 'yellow', source: 2, mastered: true,
      explanation: 'yellow 是黄色，green 是绿色，red 是红色。',
    },
    {
      topic: '日常对话', prompt: '别人说“Thank you!”时，可以怎样回答？',
      options: ['Hello!', 'Good evening!', "You’re welcome!"], answer: "You’re welcome!", source: 3, mastered: true,
      explanation: 'Thank you! 是谢谢你，You’re welcome! 是不用谢。',
    },
  ],
}

export function dayLabel(daysAgo = 0) {
  const day = new Date()
  day.setDate(day.getDate() - daysAgo)
  return day.toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' })
}
