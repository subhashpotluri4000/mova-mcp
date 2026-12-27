'use client'
import { useEffect } from 'react'

/**
 * Supabase allows one "Site URL" per project, and its sign-in page for AI apps has to be on it, so that is this site.
 * Links in MOVA's emails (such as "confirm your email") therefore land here first. This passes them on to MOVA.
 */
export function BackToMova({ mova }: { mova: string }) {
  useEffect(() => {
    if (/^#(.*&)?(access_token|error)=/.test(window.location.hash)) window.location.replace(mova + window.location.hash)
  }, [mova])
  return null
}
