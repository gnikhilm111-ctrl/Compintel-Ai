import React, { useEffect, useState } from 'react';
import { NavLink, Link } from 'react-router-dom';
import { BrainCircuit, Sparkles, Clock, LayoutDashboard, UserCheck, Bell, GitCompare, LogOut, ShieldCheck } from 'lucide-react';
import { api } from '../services/api';

export default function Navbar() {
  const [health, setHealth] = useState(null);
  const [defaultCompetitorId, setDefaultCompetitorId] = useState(null);
  const [adminAuthenticated, setAdminAuthenticated] = useState(false);

  useEffect(() => {
    api.getHealthStatus()
      .then((res) => setHealth(res))
      .catch(() => setHealth({ status: 'offline', llmProvider: 'Backend Offline' }));

    api.getAuthSession()
      .then((res) => setAdminAuthenticated(Boolean(res?.authenticated)))
      .catch(() => setAdminAuthenticated(false));

    const refreshDefaultCompetitor = () => {
      api.getCompetitors()
        .then((res) => {
          if (Array.isArray(res?.data) && res.data.length > 0 && res.data[0]?.id) {
            setDefaultCompetitorId(res.data[0].id);
          } else {
            setDefaultCompetitorId(null);
          }
        })
        .catch(() => {
          // Leave as-is when offline
        });
    };

    refreshDefaultCompetitor();

    const onSessionChanged = (e) => {
      setAdminAuthenticated(Boolean(e?.detail?.authenticated));
    };
    const onSessionExpired = () => setAdminAuthenticated(false);

    window.addEventListener('compintel:session-changed', onSessionChanged);
    window.addEventListener('compintel:session-expired', onSessionExpired);
    window.addEventListener('compintel:competitors-changed', refreshDefaultCompetitor);
    return () => {
      window.removeEventListener('compintel:session-changed', onSessionChanged);
      window.removeEventListener('compintel:session-expired', onSessionExpired);
      window.removeEventListener('compintel:competitors-changed', refreshDefaultCompetitor);
    };
  }, []);

  const handleLogout = async () => {
    await api.logoutAdminSession().catch(() => {});
    setAdminAuthenticated(false);
  };

  const navItems = [
    { name: 'Dashboard', path: '/', icon: LayoutDashboard },
    { name: 'Competitors', path: defaultCompetitorId ? `/competitors/${defaultCompetitorId}` : '/competitors', icon: UserCheck },
    { name: 'Compare', path: '/compare', icon: GitCompare },
    { name: 'Timeline', path: '/timeline', icon: Clock },
    { name: 'Alerts', path: '/alerts', icon: Bell },
    { name: 'AI Analyst', path: '/analyst', icon: Sparkles },
  ];

  const dbStatus = health?.database?.status;
  const isOffline = health?.status === 'offline';
  const isDbConnected = !isOffline && dbStatus === 'connected';

  const statusDotClass = isOffline
    ? 'bg-rose-500'
    : isDbConnected
      ? 'bg-emerald-500'
      : 'bg-amber-400';

  const statusLabel = isOffline
    ? 'System Offline'
    : isDbConnected
      ? 'PostgreSQL Active'
      : 'DB Unconfigured';

  return (
    <header className="sticky top-0 z-50 glass-panel border-b border-slate-800 bg-slate-950/80 backdrop-blur-md">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-2">

        {/* Logo & Brand */}
        <Link to="/" className="flex items-center space-x-2.5 group shrink-0">
          <div className="p-2 rounded-xl bg-gradient-to-tr from-brand-600 to-indigo-500 text-white shadow-lg shadow-brand-500/25 group-hover:scale-105 transition-transform duration-200">
            <BrainCircuit className="w-6 h-6" />
          </div>
          <div>
            <div className="flex items-center space-x-2">
              <span className="font-extrabold text-xl tracking-tight bg-gradient-to-r from-white via-slate-200 to-indigo-300 bg-clip-text text-transparent">
                CompIntel
              </span>
              <span className="px-2 py-0.5 text-xs font-bold bg-brand-500/20 text-brand-400 border border-brand-500/30 rounded-full">
                AI
              </span>
            </div>
            <p className="text-[10px] text-slate-400 font-medium tracking-wider uppercase">
              Hindsight Memory Agent
            </p>
          </div>
        </Link>

        {/* Navigation Links */}
        <nav className="hidden md:flex items-center space-x-1 bg-slate-900/60 p-1 rounded-xl border border-slate-800">
          {navItems.map((item) => {
            const Icon = item.icon;
            return (
              <NavLink
                key={item.name}
                to={item.path}
                end={item.path === '/'}
                className={({ isActive }) =>
                  `flex items-center space-x-1.5 px-2.5 lg:px-3 py-1.5 rounded-lg text-xs lg:text-sm font-medium transition-all duration-200 whitespace-nowrap ${
                    isActive
                      ? 'bg-brand-600 text-white shadow-md shadow-brand-600/30 font-semibold'
                      : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/50'
                  }`
                }
              >
                <Icon className="w-4 h-4" />
                <span>{item.name}</span>
              </NavLink>
            );
          })}
        </nav>

        {/* Status Pills & Indicators */}
        <div className="flex items-center space-x-2.5 shrink-0">
          <div
            title={`${statusLabel} — ${health?.llmProvider || 'Checking LLM status...'}`}
            className="hidden xl:flex items-center space-x-2 px-2.5 py-1.5 rounded-full bg-slate-900 border border-slate-800 text-xs whitespace-nowrap"
          >
            <span className={`inline-flex rounded-full h-2 w-2 ${statusDotClass}`}></span>
            <span className="text-slate-300 font-mono">{statusLabel}</span>
            <span className="hidden 2xl:inline text-slate-500">|</span>
            <span className="hidden 2xl:inline text-brand-400 font-semibold">
              {health ? (health.groqConfigured ? 'Groq Active' : 'Local Fallback') : 'Checking...'}
            </span>
          </div>

          {adminAuthenticated && (
            <button
              type="button"
              onClick={handleLogout}
              title="Sign out of Admin Session"
              className="flex items-center space-x-1.5 px-3 py-1.5 text-xs font-semibold rounded-xl bg-emerald-500/10 hover:bg-rose-500/15 text-emerald-300 hover:text-rose-300 border border-emerald-500/30 hover:border-rose-500/30 transition-colors"
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Sign Out</span>
              <LogOut className="w-3 h-3" />
            </button>
          )}

          <Link
            to="/analyst"
            className="flex items-center space-x-2 px-3.5 py-2 text-xs sm:text-sm font-semibold rounded-xl bg-gradient-to-r from-brand-600 to-indigo-600 text-white hover:from-brand-500 hover:to-indigo-500 shadow-md shadow-brand-600/20 transition-all transform hover:-translate-y-0.5 active:translate-y-0 whitespace-nowrap"
          >
            <Sparkles className="w-4 h-4 shrink-0" />
            <span className="hidden sm:inline">Ask AI Agent</span>
          </Link>
        </div>

      </div>

      {/* Mobile nav bar */}
      <div className="md:hidden grid grid-cols-6 gap-0.5 px-1 py-2 bg-slate-950/90 border-t border-slate-900">
        {navItems.map((item) => {
          const Icon = item.icon;
          return (
            <NavLink
              key={item.name}
              to={item.path}
              end={item.path === '/'}
              className={({ isActive }) =>
                `flex flex-col items-center justify-center py-1 px-1 text-[10px] font-medium truncate ${
                  isActive ? 'text-brand-400 font-bold' : 'text-slate-400'
                }`
              }
            >
              <Icon className="w-4 h-4 mb-0.5 shrink-0" />
              <span>{item.name}</span>
            </NavLink>
          );
        })}
      </div>
    </header>
  );
}
