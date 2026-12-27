import type { ReactNode } from 'react'
import './style.css'

export const metadata = { title: 'MOVA for AI apps', robots: { index: false } }

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <main className="card">
          <img src="/brand/mova-logo-on-dark.svg" alt="MOVA" height={34} />
          {children}
        </main>
      </body>
    </html>
  )
}
