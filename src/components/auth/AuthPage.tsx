import React, { useState } from 'react';
import { 
  ArrowLeft,
  Eye, 
  EyeOff, 
  CheckCircle2, 
  AlertCircle, 
  ShieldCheck, 
  ArrowRight, 
  Lock, 
  Mail, 
  User, 
  Calendar,
  Check,
  Building2,
  Ticket as TicketIcon,
  Sparkles,
  Copy
} from 'lucide-react';
import { AuthUser } from '../../types';
import { store } from '../../lib/store';
import { supabase, isSupabaseConfigured, fetchUserRoleFromSupabase } from '../../lib/supabase';
import {
  isValidEmail,
  sanitizeText,
  sanitizeSelfSignupRole,
  normalizePlatformRole,
  registerLocalCredential,
  verifyLocalCredential,
  generateStrongPassword,
  evaluatePasswordStrength,
} from '../../lib/security';
import confetti from 'canvas-confetti';

import heroFestivalImg from '../../assets/images/hero_afro_festival_1791591623547.jpg';

interface AuthPageProps {
  initialMode?: 'login' | 'signup';
  onBack: () => void;
  onAuthenticated: (user: AuthUser) => void;
  onOpenAdminConsole?: () => void;
  theme?: 'light' | 'dark';
}

export const AuthPage: React.FC<AuthPageProps> = ({
  initialMode = 'login',
  onBack,
  onAuthenticated,
  onOpenAdminConsole,
  theme = 'dark',
}) => {
  const isDark = theme === 'dark';

  const [mode, setMode] = useState<'login' | 'signup'>(initialMode);
  const [role, setRole] = useState<'attendee' | 'organizer'>('attendee');
  const [isForgotPassword, setIsForgotPassword] = useState(false);
  const [isMagicLink, setIsMagicLink] = useState(false);

  // Form Fields
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [copiedSuggested, setCopiedSuggested] = useState(false);

  // Feedback & Loading
  const [isLoading, setIsLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successNotice, setSuccessNotice] = useState<string | null>(null);
  const [forgotEmailSent, setForgotEmailSent] = useState(false);

  const passwordStrength = evaluatePasswordStrength(password, email);

  const handleSuggestPassword = () => {
    const suggested = generateStrongPassword(16);
    setPassword(suggested);
    setShowPassword(true);
    setErrorMsg(null);
    setCopiedSuggested(false);
  };

  const handleCopyPassword = async () => {
    if (!password) return;
    try {
      await navigator.clipboard.writeText(password);
      setCopiedSuggested(true);
      setTimeout(() => setCopiedSuggested(false), 2000);
    } catch {
      // Clipboard API unavailable
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessNotice(null);

    const cleanEmail = email.trim().toLowerCase();
    const cleanName = sanitizeText(name, 100);

    if (mode === 'signup' && !cleanName) {
      setErrorMsg('Please specify your full name.');
      return;
    }

    if (!cleanEmail || !isValidEmail(cleanEmail)) {
      setErrorMsg('Please enter a valid email address.');
      return;
    }

    if (!password.trim()) {
      setErrorMsg('Please enter your password.');
      return;
    }

    if (mode === 'signup' && !passwordStrength.meetsPolicy) {
      setErrorMsg(
        passwordStrength.issues[0] ||
          'Password must be at least 8 characters and include a mix of uppercase, lowercase, numbers, or symbols.'
      );
      return;
    }

    const safeRole = sanitizeSelfSignupRole(role);
    setIsLoading(true);

    if (isSupabaseConfigured()) {
      try {
        if (mode === 'signup') {
          const { data, error } = await supabase.auth.signUp({
            email: cleanEmail,
            password,
            options: {
              emailRedirectTo: window.location.origin,
              data: {
                full_name: cleanName,
                role: safeRole,
              },
            },
          });

          if (error) {
            setErrorMsg(error.message);
            setIsLoading(false);
            return;
          }

          if (!data.user) {
            setErrorMsg('Unable to create account. Please verify your details and try again.');
            setIsLoading(false);
            return;
          }

          setIsLoading(false);

          if (!data.session) {
            setSuccessNotice(
              `Verification link sent to ${cleanEmail}. Please confirm your email before signing in.`
            );
            return;
          }

          confetti({ particleCount: 80, spread: 70, origin: { y: 0.6 } });
          const userId = data.user.id;
          const authenticatedUser: AuthUser = {
            id: userId,
            name: cleanName,
            email: data.user.email || cleanEmail,
            role: safeRole,
            provider: 'supabase',
            organizationId: safeRole === 'organizer' ? 'org-' + userId.slice(0, 8) : undefined,
          };
          store.setCurrentUser(authenticatedUser);
          onAuthenticated(authenticatedUser);
          return;
        } else {
          const { data, error } = await supabase.auth.signInWithPassword({
            email: cleanEmail,
            password,
          });

          if (error || !data.user) {
            setErrorMsg(error?.message || 'Invalid email or password.');
            setIsLoading(false);
            return;
          }

          const resolvedRole = await fetchUserRoleFromSupabase(
            data.user.id,
            data.user.user_metadata?.role
          );
          const safeResolvedRole: AuthUser['role'] = normalizePlatformRole(resolvedRole, 'attendee');

          setIsLoading(false);
          const authenticatedUser: AuthUser = {
            id: data.user.id,
            name: sanitizeText(data.user.user_metadata?.full_name, 100) || cleanEmail.split('@')[0],
            email: data.user.email || cleanEmail,
            role: safeResolvedRole,
            provider: 'supabase',
            organizationId: safeResolvedRole === 'organizer' ? 'org-' + data.user.id.slice(0, 8) : undefined,
          };
          store.setCurrentUser(authenticatedUser);
          onAuthenticated(authenticatedUser);
          return;
        }
      } catch (err: any) {
        setErrorMsg(err?.message || 'Authentication service error. Please try again.');
        setIsLoading(false);
        return;
      }
    }

    // Offline salted credential fallback strictly when Supabase is unconfigured
    try {
      const account =
        mode === 'signup'
          ? await registerLocalCredential({
              email: cleanEmail,
              password,
              name: cleanName,
              role: safeRole,
            })
          : await verifyLocalCredential(cleanEmail, password);

      setIsLoading(false);
      const authenticatedUser: AuthUser = {
        id: account.id,
        name: account.name,
        email: account.email,
        role: account.role,
        provider: 'password',
        organizationId: account.role === 'organizer' ? 'org-' + account.id.slice(-8) : undefined,
      };
      store.setCurrentUser(authenticatedUser);
      if (mode === 'signup') {
        confetti({ particleCount: 80, spread: 70, origin: { y: 0.6 } });
      }
      onAuthenticated(authenticatedUser);
    } catch (err: any) {
      setIsLoading(false);
      setErrorMsg(err?.message || 'Authentication failed.');
    }
  };

  const handleForgotPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail || !isValidEmail(cleanEmail)) {
      setErrorMsg('Please specify a valid registered email address.');
      return;
    }
    setIsLoading(true);
    try {
      if (isSupabaseConfigured()) {
        const { error } = await supabase.auth.resetPasswordForEmail(cleanEmail, {
          redirectTo: window.location.origin,
        });
        if (error) {
          setErrorMsg(error.message);
          setIsLoading(false);
          return;
        }
      }
      setIsLoading(false);
      setForgotEmailSent(true);
    } catch (err: any) {
      setIsLoading(false);
      setErrorMsg(err?.message || 'Unable to dispatch recovery email.');
    }
  };

  return (
    <div className={`min-h-screen transition-colors ${
      isDark ? 'bg-black text-white' : 'bg-white text-black'
    }`}>
      
      {/* Top Header */}
      <div className={`sticky top-18 z-30 w-full transition-colors ${
        isDark ? 'bg-black/95 text-white' : 'bg-white/95 text-black'
      }`}>
        <div className="w-full px-4 sm:px-6 lg:px-8 py-3.5 flex items-center justify-between gap-4">
          
          <button
            onClick={onBack}
            className={`inline-flex items-center gap-2 text-xs font-bold uppercase tracking-wider transition-opacity cursor-pointer ${
              isDark ? 'text-white hover:opacity-75' : 'text-black hover:opacity-75'
            }`}
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Back to Marketplace</span>
          </button>

          <span className="text-xs font-mono uppercase tracking-widest opacity-60">
            NEXORA Identity Gateway
          </span>

        </div>
      </div>

      {/* Main Expansive Webpage Container */}
      <div className="w-full max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-10 space-y-8">
        
        <div className={`grid grid-cols-1 lg:grid-cols-12 rounded-3xl overflow-hidden shadow-2xl ${
          isDark ? 'bg-[#0E0E12]' : 'bg-neutral-50'
        }`}>
          
          {/* Left Column (5 cols): Branded Showcase with Photography */}
          <div className="lg:col-span-5 relative overflow-hidden hidden lg:flex flex-col justify-between p-10 min-h-[640px] text-white">
            <img
              src={heroFestivalImg}
              alt="Nexora African Concert Experience"
              className="absolute inset-0 w-full h-full object-cover filter brightness-75 scale-105"
            />
            <div className="absolute inset-0 bg-gradient-to-t from-black via-black/60 to-black/30 pointer-events-none" />

            <div className="relative z-10 space-y-2">
              <span className="text-2xl font-black tracking-tight">NEXORA</span>
              <p className="text-xs font-mono opacity-80">
                The Pan-African Event Commerce Platform
              </p>
            </div>

            <div className="relative z-10 space-y-4">
              <div className="space-y-2">
                <span className="px-3 py-1 rounded-full text-[10px] font-mono uppercase tracking-wider bg-white/20 backdrop-blur-md">
                  Cryptographic Passports
                </span>
                <h3 className="text-2xl font-black leading-tight">
                  Seamless Access Across Africa & the Diaspora.
                </h3>
                <p className="text-xs opacity-80 leading-relaxed font-mono">
                  Instant gate verification, zero fraudulent scalping, and localized settlements across 14 African currencies.
                </p>
              </div>

              <div className="pt-4 border-t border-white/20 text-[11px] font-mono opacity-70 flex items-center justify-between">
                <span>Verified PCI-DSS</span>
                <span>POPIA & NDPA Compliant</span>
              </div>
            </div>
          </div>

          {/* Right Column (7 cols): Authentication Forms & Fast Login */}
          <div className="lg:col-span-7 p-6 sm:p-12 space-y-8">
            
            {/* Header Tabs: Login vs Sign up */}
            <div className="flex items-center justify-between">
              <div className={`flex items-center gap-1 p-1 rounded-xl ${
                isDark ? 'bg-black' : 'bg-neutral-200'
              }`}>
                <button
                  type="button"
                  onClick={() => { setMode('login'); setIsForgotPassword(false); setErrorMsg(null); }}
                  className={`px-5 py-2 text-xs font-bold rounded-lg transition-all cursor-pointer ${
                    mode === 'login' && !isForgotPassword
                      ? (isDark ? 'bg-white text-black shadow-xs' : 'bg-black text-white shadow-xs')
                      : (isDark ? 'text-white/60 hover:text-white' : 'text-black/60 hover:text-black')
                  }`}
                >
                  Log In
                </button>
                <button
                  type="button"
                  onClick={() => { setMode('signup'); setIsForgotPassword(false); setErrorMsg(null); }}
                  className={`px-5 py-2 text-xs font-bold rounded-lg transition-all cursor-pointer ${
                    mode === 'signup' && !isForgotPassword
                      ? (isDark ? 'bg-white text-black shadow-xs' : 'bg-black text-white shadow-xs')
                      : (isDark ? 'text-white/60 hover:text-white' : 'text-black/60 hover:text-black')
                  }`}
                >
                  Create Account
                </button>
              </div>

              <span className="text-xs font-mono opacity-60 hidden sm:inline">
                Instant Verification
              </span>
            </div>

            {/* Standard Credentials Form */}
            {!isForgotPassword ? (
              <form onSubmit={handleSubmit} className="space-y-4">
                
                {/* Role Switcher on Sign Up */}
                {mode === 'signup' && (
                  <div className="space-y-1.5">
                    <label className="block text-xs font-mono font-bold opacity-70">Account Type</label>
                    <div className="grid grid-cols-2 gap-3">
                      <button
                        type="button"
                        onClick={() => setRole('attendee')}
                        className={`p-3 rounded-xl text-left cursor-pointer transition-all ${
                          role === 'attendee'
                            ? (isDark ? 'bg-white text-black font-bold' : 'bg-black text-white font-bold')
                            : (isDark ? 'bg-black text-white/70' : 'bg-white text-black/70')
                        }`}
                      >
                        <span className="text-xs block">Attendee</span>
                        <span className="text-[10px] opacity-70 block">Book tickets & store passes</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setRole('organizer')}
                        className={`p-3 rounded-xl text-left cursor-pointer transition-all ${
                          role === 'organizer'
                            ? (isDark ? 'bg-white text-black font-bold' : 'bg-black text-white font-bold')
                            : (isDark ? 'bg-black text-white/70' : 'bg-white text-black/70')
                        }`}
                      >
                        <span className="text-xs block">Event Organizer</span>
                        <span className="text-[10px] opacity-70 block">Publish events & gate check-in</span>
                      </button>
                    </div>
                  </div>
                )}

                {/* Name field for sign up */}
                {mode === 'signup' && (
                  <div>
                    <label htmlFor="auth-name" className="block text-xs font-mono font-bold mb-1 opacity-70">Full Name</label>
                    <input
                      id="auth-name"
                      name="name"
                      type="text"
                      autoComplete="name"
                      required
                      value={name}
                      onChange={e => setName(e.target.value)}
                      placeholder="Full Name"
                      className={`w-full px-4 py-3 rounded-xl text-sm focus:outline-none ${
                        isDark ? 'bg-black text-white' : 'bg-white text-black'
                      }`}
                    />
                  </div>
                )}

                {/* Email field */}
                <div>
                  <label htmlFor="auth-email" className="block text-xs font-mono font-bold mb-1 opacity-70">Email Address</label>
                  <input
                    id="auth-email"
                    name="email"
                    type="email"
                    autoComplete="email"
                    inputMode="email"
                    required
                    value={email}
                    onChange={e => setEmail(e.target.value)}
                    placeholder="name@domain.com"
                    className={`w-full px-4 py-3 rounded-xl text-sm focus:outline-none ${
                      isDark ? 'bg-black text-white' : 'bg-white text-black'
                    }`}
                  />
                </div>

                {/* Password field */}
                <div>
                  <div className="flex justify-between items-center mb-1 gap-2">
                    <label htmlFor="auth-password" className="text-xs font-mono font-bold opacity-70">Password</label>
                    <div className="flex items-center gap-3">
                      {mode === 'signup' && (
                        <button
                          type="button"
                          onClick={handleSuggestPassword}
                          className={`inline-flex items-center gap-1.5 text-[11px] font-mono font-semibold px-2.5 py-1 rounded-lg transition-colors cursor-pointer ${
                            isDark
                              ? 'bg-white/10 hover:bg-white/20 text-emerald-300'
                              : 'bg-black/5 hover:bg-black/10 text-emerald-700'
                          }`}
                        >
                          <Sparkles className="w-3 h-3" />
                          <span>Suggest strong password</span>
                        </button>
                      )}
                      {mode === 'login' && (
                        <button
                          type="button"
                          onClick={() => setIsForgotPassword(true)}
                          className="text-[11px] font-mono opacity-70 hover:opacity-100 underline cursor-pointer"
                        >
                          Forgot?
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="relative">
                    <input
                      id="auth-password"
                      name="password"
                      type={showPassword ? 'text' : 'password'}
                      autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                      minLength={mode === 'signup' ? 8 : undefined}
                      required
                      value={password}
                      onChange={e => {
                        setPassword(e.target.value);
                        setCopiedSuggested(false);
                      }}
                      placeholder="••••••••••••"
                      className={`w-full px-4 py-3 rounded-xl text-sm focus:outline-none ${
                        mode === 'signup' && password ? 'pr-20' : 'pr-10'
                      } ${isDark ? 'bg-black text-white' : 'bg-white text-black'}`}
                    />
                    {mode === 'signup' && password && (
                      <button
                        type="button"
                        onClick={handleCopyPassword}
                        aria-label="Copy password"
                        title={copiedSuggested ? 'Copied' : 'Copy password'}
                        className="absolute right-10 top-1/2 -translate-y-1/2 opacity-60 hover:opacity-100 cursor-pointer p-1"
                      >
                        {copiedSuggested ? (
                          <Check className="w-4 h-4 text-emerald-400" />
                        ) : (
                          <Copy className="w-4 h-4" />
                        )}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setShowPassword(!showPassword)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-3 top-1/2 -translate-y-1/2 opacity-50 hover:opacity-100 cursor-pointer p-1"
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>

                  {/* Live Password Strength Meter during Sign Up */}
                  {mode === 'signup' && password && (
                    <div className="mt-2.5 space-y-1.5">
                      <div className="flex justify-between items-center text-[11px] font-mono">
                        <span className="opacity-70">
                          Strength: <strong className={passwordStrength.score >= 3 ? 'text-emerald-400' : 'text-amber-400'}>{passwordStrength.label}</strong>
                        </span>
                        <span className="opacity-60">
                          {passwordStrength.meetsPolicy ? 'Meets security standard' : passwordStrength.issues[0]}
                        </span>
                      </div>
                      <div className="grid grid-cols-4 gap-1.5 h-1">
                        {[1, 2, 3, 4].map((step) => (
                          <div
                            key={step}
                            className={`h-1 rounded-full transition-all ${
                              step <= passwordStrength.score
                                ? passwordStrength.color
                                : isDark
                                ? 'bg-white/10'
                                : 'bg-black/10'
                            }`}
                          />
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                {/* Success / Error message */}
                {successNotice && (
                  <div className="p-3 rounded-xl bg-emerald-500/20 text-emerald-400 text-xs font-mono flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                    <span>{successNotice}</span>
                  </div>
                )}

                {errorMsg && (
                  <div className="p-3 rounded-xl bg-red-500/20 text-red-400 text-xs font-mono flex items-center gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    <span>{errorMsg}</span>
                  </div>
                )}

                {/* Submit CTA */}
                <button
                  type="submit"
                  disabled={isLoading}
                  className={`w-full py-4 rounded-xl text-xs font-bold uppercase tracking-wider transition-all cursor-pointer shadow-xl disabled:opacity-50 ${
                    isDark
                      ? 'bg-white hover:bg-neutral-200 text-black'
                      : 'bg-black hover:bg-neutral-800 text-white'
                  }`}
                >
                  {isLoading ? 'Processing...' : mode === 'login' ? 'Sign In to Nexora' : 'Create Nexora Account'}
                </button>

              </form>
            ) : (
              /* Forgot Password Form */
              <form onSubmit={handleForgotPassword} className="space-y-4">
                <div className="space-y-1">
                  <h3 className="text-base font-bold">Reset Password</h3>
                  <p className="text-xs font-mono opacity-60">
                    We will send a secure recovery code to your registered email address.
                  </p>
                </div>

                {forgotEmailSent ? (
                  <div className="p-4 rounded-xl bg-emerald-500/20 text-emerald-400 text-xs font-mono font-bold text-center">
                    Recovery link dispatched to {email}. Check your inbox.
                  </div>
                ) : (
                  <>
                    <div>
                      <label className="block text-xs font-mono font-bold mb-1 opacity-70">Registered Email</label>
                      <input
                        type="email"
                        required
                        value={email}
                        onChange={e => setEmail(e.target.value)}
                        placeholder="name@domain.com"
                        className={`w-full px-4 py-3 rounded-xl text-sm focus:outline-none ${
                          isDark ? 'bg-black text-white' : 'bg-white text-black'
                        }`}
                      />
                    </div>

                    <button
                      type="submit"
                      disabled={isLoading}
                      className={`w-full py-3.5 rounded-xl text-xs font-bold uppercase tracking-wider transition-all cursor-pointer ${
                        isDark ? 'bg-white text-black hover:bg-neutral-200' : 'bg-black text-white hover:bg-neutral-800'
                      }`}
                    >
                      {isLoading ? 'Dispatching...' : 'Send Recovery Email'}
                    </button>
                  </>
                )}

                <button
                  type="button"
                  onClick={() => setIsForgotPassword(false)}
                  className="text-xs font-mono opacity-70 hover:opacity-100 underline block text-center w-full cursor-pointer"
                >
                  Return to Log in
                </button>
              </form>
            )}

            {/* Admin Console Shortcut */}
            {onOpenAdminConsole && (
              <div className="pt-4 border-t border-black/10 dark:border-white/10 text-center">
                <button
                  type="button"
                  onClick={onOpenAdminConsole}
                  className="text-xs font-mono opacity-50 hover:opacity-100 transition-opacity cursor-pointer"
                >
                  Regional Governance & Admin Console →
                </button>
              </div>
            )}

          </div>

        </div>

      </div>

    </div>
  );
};
