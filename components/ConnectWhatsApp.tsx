import React, { useCallback, useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import { BOT_NUMBER } from '../services/team';
import { ChevronRightIcon } from './icons';

/**
 * Settings → Connect WhatsApp. Farmers who used the app with email/Google and the WhatsApp bot
 * separately end up with two accounts. This gives them a one-time code (15 minutes) and opens
 * WhatsApp with "LINK <code>" typed; the bot confirms and moves the WhatsApp farm into this account
 * (database: migration 027, bot: startLink/finishLink).
 */

const WhatsAppIcon: React.FC<{ className?: string }> = ({ className }) => (
    <svg className={className} xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z" />
    </svg>
);

type LinkStatus = { connected: boolean; phone?: string };

const ConnectWhatsApp: React.FC = () => {
    const [status, setStatus] = useState<LinkStatus | null>(null);
    const [code, setCode] = useState<string | null>(null);
    const [open, setOpen] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const refresh = useCallback(async () => {
        const { data, error } = await supabase.rpc('my_whatsapp_link');
        if (!error && data) setStatus(data as LinkStatus);
    }, []);
    useEffect(() => { refresh(); }, [refresh]);

    const start = async () => {
        setOpen(true);
        setBusy(true);
        setError(null);
        setCode(null);
        const { data, error } = await supabase.rpc('create_wa_link_code');
        setBusy(false);
        if (error || !data) {
            console.error('create_wa_link_code failed', error);
            setError('Could not get a connect code just now. Please check your internet and try again.');
            return;
        }
        setCode(data as string);
    };

    const close = () => { setOpen(false); refresh(); };

    return (
        <>
            <button
                onClick={status?.connected ? undefined : start}
                disabled={status === null}
                className="w-full flex items-center justify-between text-left p-4 border-b border-border last:border-b-0 hover:bg-muted transition-colors disabled:opacity-60"
            >
                <div className="flex items-center gap-4">
                    <div className="bg-primary/10 p-2 rounded-lg"><WhatsAppIcon className="w-6 h-6 text-primary" /></div>
                    <div>
                        <p className="font-bold text-text-primary">{status?.connected ? 'WhatsApp connected' : 'Connect WhatsApp'}</p>
                        <p className="text-sm text-text-secondary">
                            {status === null ? 'Checking…'
                                : status.connected ? `Records from ${status.phone} show here. To change it, email hello@bonchieagro.com.`
                                : 'Log your farm on WhatsApp and see it here. Started on WhatsApp? This brings that farm into this account.'}
                        </p>
                    </div>
                </div>
                {!status?.connected && <ChevronRightIcon className="w-5 h-5 text-text-secondary" />}
            </button>

            {open && (
                <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4" onClick={close}>
                    <div className="bg-popover rounded-2xl shadow-lg p-6 w-full max-w-sm" onClick={e => e.stopPropagation()}>
                        <h3 className="text-lg font-bold mb-3 text-text-primary">Connect WhatsApp</h3>
                        {busy && <p className="text-text-secondary">Getting your code…</p>}
                        {error && <p className="text-danger text-sm mb-4">{error}</p>}
                        {code && (
                            <>
                                <ol className="list-decimal list-inside space-y-1 text-sm text-text-primary mb-4">
                                    <li>Tap <b>Open WhatsApp</b>, on the phone you use for your farm.</li>
                                    <li>Send the message that is already typed.</li>
                                    <li>Bonchie Agro shows this account's email. If it's yours, tap <b>Yes, connect</b>.</li>
                                </ol>
                                <p className="text-xs text-text-secondary mb-4">
                                    Your code is <span className="font-mono font-bold text-text-primary">{code}</span>. It works once, for 15 minutes.
                                    If you already logged on WhatsApp, that farm and its records move into this account.
                                </p>
                                <a
                                    href={`https://wa.me/${BOT_NUMBER}?text=${encodeURIComponent(`LINK ${code}`)}`}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="block w-full text-center bg-primary text-white font-semibold py-3 rounded-xl hover:opacity-90"
                                >
                                    Open WhatsApp
                                </a>
                            </>
                        )}
                        <button onClick={close} className="block w-full text-center text-text-secondary font-semibold py-3 mt-2 hover:underline">
                            {code ? 'Done' : 'Close'}
                        </button>
                    </div>
                </div>
            )}
        </>
    );
};

export default ConnectWhatsApp;
