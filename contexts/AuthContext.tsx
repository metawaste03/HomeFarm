import React, { createContext, useContext, useEffect, useState, ReactNode } from 'react';
import { User, Session, AuthError } from '@supabase/supabase-js';
import { supabase } from '../lib/supabase';
import { invitesService } from '../services/database';

interface AuthContextType {
    user: User | null;
    session: Session | null;
    loading: boolean;
    signUp: (email: string, password: string, fullName: string) => Promise<{ error: AuthError | null }>;
    signIn: (email: string, password: string) => Promise<{ error: AuthError | null }>;
    signInWithGoogle: () => Promise<{ error: AuthError | null }>;
    signOut: () => Promise<void>;
    resetPassword: (email: string) => Promise<{ error: AuthError | null }>;
    updatePassword: (newPassword: string) => Promise<{ error: AuthError | null }>;
    updateProfile: (data: { fullName?: string; avatarUrl?: string }) => Promise<{ error: AuthError | null }>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

/**
 * Farmers who signed up on WhatsApp have no password. The bot sends them a one-time link
 * (app.bonchieagro.com/?wa=<code>, from the APP command); this exchanges the code for a session,
 * replacing any other account signed in on this device, then removes the code from the address bar.
 */
let whatsAppSignIn: Promise<void> | null = null;
const signInFromWhatsAppLink = () => (whatsAppSignIn ??= exchangeWhatsAppCode()); // the code works only once

async function exchangeWhatsAppCode() {
    const params = new URLSearchParams(window.location.search);
    const code = params.get('wa');
    if (!code) return;
    params.delete('wa');
    const rest = params.toString();
    window.history.replaceState(null, '', window.location.pathname + (rest ? `?${rest}` : '') + window.location.hash);
    const { error } = await supabase.auth.verifyOtp({ token_hash: code, type: 'magiclink' });
    if (error) {
        console.error('WhatsApp sign-in link failed:', error.message);
        setTimeout(() => window.alert(
            'This sign-in link has expired or was already used.\n\nSend APP to Bonchie Agro on WhatsApp to get a new one.'
        ), 0);
    }
}

export const AuthProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
    const [user, setUser] = useState<User | null>(null);
    const [session, setSession] = useState<Session | null>(null);
    const [loading, setLoading] = useState(true);

    // Process any pending invites for a user after authentication
    const processPendingInvites = async (userId: string, email: string) => {
        try {
            const results = await invitesService.processForUser(userId, email);
            if (results.length > 0) {
                const successful = results.filter(r => r.success);
                if (successful.length > 0) {
                    console.log(`Processed ${successful.length} pending invite(s) for ${email}`);
                }
            }
        } catch (error) {
            // Silently fail - invites table might not exist yet
            console.log('Could not process invites (table may not exist yet):', error);
        }
    };

    useEffect(() => {
        // Get initial session (after signing in from a WhatsApp link, if the page was opened with one)
        signInFromWhatsAppLink().then(() => supabase.auth.getSession()).then(({ data: { session } }) => {
            setSession(session);
            setUser(session?.user ?? null);
            setLoading(false);

            // Process pending invites if user is logged in
            if (session?.user) {
                processPendingInvites(session.user.id, session.user.email || '');
            }
        });

        // Listen for auth changes
        const {
            data: { subscription },
        } = supabase.auth.onAuthStateChange((event, session) => {
            setSession(session);
            setUser(session?.user ?? null);
            setLoading(false);

            // Process pending invites on sign in or sign up
            if ((event === 'SIGNED_IN' || event === 'USER_UPDATED') && session?.user) {
                processPendingInvites(session.user.id, session.user.email || '');
            }
        });

        return () => subscription.unsubscribe();
    }, []);

    const signUp = async (email: string, password: string, fullName: string) => {
        const { error } = await supabase.auth.signUp({
            email,
            password,
            options: {
                data: {
                    full_name: fullName,
                },
                emailRedirectTo: `${window.location.origin}/`,
            },
        });
        return { error };
    };

    const signIn = async (email: string, password: string) => {
        const { error } = await supabase.auth.signInWithPassword({
            email,
            password,
        });
        return { error };
    };

    const signOut = async () => {
        await supabase.auth.signOut();
    };

    const signInWithGoogle = async () => {
        // Detect if running inside Capacitor native shell
        const isNative = typeof (window as any).Capacitor !== 'undefined';
        const redirectTo = isNative
            ? 'com.homefarm.app://login'  // Android deep-link scheme
            : `${window.location.origin}/`;

        const { error } = await supabase.auth.signInWithOAuth({
            provider: 'google',
            options: {
                redirectTo,
            },
        });
        return { error };
    };

    const resetPassword = async (email: string) => {
        const { error } = await supabase.auth.resetPasswordForEmail(email, {
            redirectTo: `${window.location.origin}/reset-password`,
        });
        return { error };
    };

    const updatePassword = async (newPassword: string) => {
        const { error } = await supabase.auth.updateUser({
            password: newPassword,
        });
        return { error };
    };

    const updateProfile = async (data: { fullName?: string; avatarUrl?: string }) => {
        const { error } = await supabase.auth.updateUser({
            data: {
                full_name: data.fullName,
                avatar_url: data.avatarUrl,
            },
        });
        return { error };
    };

    return (
        <AuthContext.Provider
            value={{
                user,
                session,
                loading,
                signUp,
                signIn,
                signInWithGoogle,
                signOut,
                resetPassword,
                updatePassword,
                updateProfile,
            }}
        >
            {children}
        </AuthContext.Provider>
    );
};

export const useAuth = () => {
    const context = useContext(AuthContext);
    if (context === undefined) {
        throw new Error('useAuth must be used within an AuthProvider');
    }
    return context;
};
