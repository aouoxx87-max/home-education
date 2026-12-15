import { useState, type FormEvent } from 'react'
import { ArrowRight, CircleHelp, Eye, EyeOff, LockKeyhole, Rocket, UserRound } from 'lucide-react'
import type { Student } from './main'
import { Dialog } from './Dialog'
import './login.css'

const demo = { account: 'star', password: '123456' }
const rememberedKey = 'xingya.account'

interface Props {
  onLogin: (student: Student) => void
  initialError: string
}

export function Login({ onLogin, initialError }: Props) {
  const [account, setAccount] = useState(() => localStorage.getItem(rememberedKey) ?? '')
  const [password, setPassword] = useState('')
  const [remember, setRemember] = useState(Boolean(account))
  const [visible, setVisible] = useState(false)
  const [help, setHelp] = useState(false)
  const [error, setError] = useState(initialError)
  const [busy, setBusy] = useState(false)

  function submit(event: FormEvent) {
    event.preventDefault()
    if (!account.trim() || !password) {
      setError('请填写账号和密码')
      return
    }
    void login({ account: account.trim(), password })
  }

  async function login(credentials: typeof demo) {
    try {
      setBusy(true)
      setError('')
      const response = await fetch('/api/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(credentials),
      })
      if (!response.ok) {
        setError(response.status === 401 ? '账号或密码不对，请再试一次' : '登录失败，请稍后再试')
        return
      }
      const student: Student = await response.json()
      if (remember) localStorage.setItem(rememberedKey, credentials.account)
      else localStorage.removeItem(rememberedKey)
      onLogin(student)
    } catch {
      setError('暂时连不上学园，请检查服务后再登录')
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="login">
      <div className="scenery" />
      <div className="brand">
        <h1><img src="/wordmark.svg" alt="星芽学园" /></h1>
        <p>每天进步一点点</p>
        <svg className="flight" viewBox="0 0 150 110" aria-hidden="true">
          <path d="M3 101C45 98 84 59 54 53S48 110 105 38" stroke="white" strokeWidth="3.3" strokeDasharray="6 9" strokeLinecap="round" fill="none" />
          <path fill="#d7f0ff" d="m76 19 69-14-40 52-4-23Z" />
          <path fill="#95cdff" d="m96 31 49-26-40 52Z" />
          <path fill="white" d="m70 17 75-12-49 26Zm34 18 41-30-19 52Z" />
        </svg>
        <i className="spark big" /><i className="spark small" />
      </div>

      <section className="login-card" aria-labelledby="welcome">
        <img className="sticker" src="/star.svg" alt="" />
        <h2 id="welcome"><i />欢迎回来<i /></h2>
        <p className="greeting">准备好开启今天的学习之旅了吗？</p>
        <form onSubmit={submit}>
          <label className="input">
            <UserRound />
            <input aria-label="账号" autoComplete="username" placeholder="请输入账号" maxLength={64}
              value={account} onChange={event => setAccount(event.target.value)} />
          </label>
          <label className="input">
            <LockKeyhole />
            <input aria-label="密码" type={visible ? 'text' : 'password'} autoComplete="current-password"
              placeholder="请输入密码" maxLength={128} value={password} onChange={event => setPassword(event.target.value)} />
            <button className="icon-button" type="button" onClick={() => setVisible(!visible)}
              aria-label={visible ? '隐藏密码' : '显示密码'}>
              {visible ? <Eye /> : <EyeOff />}
            </button>
          </label>
          <div className="login-options">
            <label><input type="checkbox" checked={remember} onChange={event => setRemember(event.target.checked)} />记住账号</label>
            <button type="button" onClick={() => setHelp(true)}><CircleHelp size={16} />登录帮助</button>
          </div>
          {error && <p role="alert">{error}</p>}
          <button type="submit" className="primary login-button" disabled={busy}>
            <span>{busy ? '登录中…' : '登录'}</span><ArrowRight strokeWidth={2.8} />
          </button>
        </form>
        <div className="demo-row">
          <button type="button" disabled={busy} onClick={() => login(demo)}>
            <Rocket size={20} />一键体验
          </button>
        </div>
      </section>
      {help && (
        <Dialog title="登录帮助" onClose={() => setHelp(false)}>
          <p>学园正在试用中，点击「一键体验」就可以进入。也可以用下面的体验账号登录。</p>
          <dl className="credentials">
            <dt>账号</dt><dd>{demo.account}</dd>
            <dt>密码</dt><dd>{demo.password}</dd>
          </dl>
          <button className="primary" onClick={() => setHelp(false)}>我知道了</button>
        </Dialog>
      )}
    </main>
  )
}
