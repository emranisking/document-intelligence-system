'use client';
import { useRouter } from 'next/navigation';
import { FormEvent, useState } from 'react';
import { api } from '@/lib/api';

export default function Login() {
  const router = useRouter();
  const [error, setError] = useState('');
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      await api('/auth/login', { method: 'POST', body: JSON.stringify(Object.fromEntries(form)) });
      router.push('/');
    } catch (e: any) {
      setError(e.message);
    }
  }
  return (
    <div className="login">
      <div className="side">
        <span className="eyebrow">DocIntel</span>
        <h1>Invoices read, checked and searchable.</h1>
        <p>Upload PDFs, scans and spreadsheets. DocIntel extracts the figures, verifies the arithmetic and shows you only what needs a human.</p>
        <div className="arches" aria-hidden><i style={{ height: 70 }} /><i style={{ height: 110 }} /><i style={{ height: 90, opacity: .35 }} /></div>
      </div>
      <form onSubmit={submit}>
        <h2>Sign in</h2>
        {error && <div className="alert">{error}</div>}
        <p><label htmlFor="email">Email</label><input id="email" name="email" type="email" required autoComplete="username" /></p>
        <p><label htmlFor="password">Password</label><input id="password" name="password" type="password" required autoComplete="current-password" /></p>
        <button style={{ width: '100%' }}>Sign in</button>
      </form>
    </div>
  );
}
