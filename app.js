import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { createRoot } from 'react-dom/client';
import twemoji from 'twemoji';
import {
    authApi, fetchBinance, fetchBybit, fetchFundingOnly,
    computeSpreads, REFRESH, FUNDING_REFRESH
} from './api.js';
import {
    LoginModal, Icon, TVModal, FundingHistoryModal, PortfolioView, Card
} from './components.js';

// ─── Main App ─────────────────────────────────────────────────────────────────
function App() {
    const [favorites, setFavorites] = useState(() => {
        try {
            const saved = localStorage.getItem('rb_favs');
            return new Set(saved ? JSON.parse(saved) : []);
        } catch (e) { return new Set(); }
    });
    const [tab, setTab] = useState(() => localStorage.getItem('rb_tab') || 'all');
    const [minS, setMinS] = useState(() => localStorage.getItem('rb_mins') || '1.0');
    const [filters, setFilters] = useState(() => {
        try {
            const saved = localStorage.getItem('rb_filters');
            return saved ? JSON.parse(saved) : { minVol: 20000000, minFundingBenefit: -0.3 };
        } catch { return { minVol: 20000000, minFundingBenefit: -0.3 }; }
    });

    const [allData, setAllData] = useState(null);
    const [sort, setSort] = useState('spread');
    const [loading, setLoading] = useState(true);
    const [cd, setCd] = useState(REFRESH);
    const [tvSymbol, setTvSymbol] = useState(null);
    const [searchTicker, setSearchTicker] = useState('');

    const [view, setView] = useState('scanner');
    const [watchlist, setWatchlist] = useState(() => {
        try {
            const saved = localStorage.getItem('rb_watchlist');
            return new Set(saved ? JSON.parse(saved) : []);
        } catch { return new Set(); }
    });

    const [directions, setDirections] = useState(() => {
        try {
            const saved = localStorage.getItem('rb_directions');
            return saved ? JSON.parse(saved) : {};
        } catch { return {}; }
    });
    const [apiKeys, setApiKeys] = useState(() => {
        try {
            const saved = localStorage.getItem('rb_api_keys');
            return saved ? JSON.parse(saved) : null;
        } catch { return null; }
    });
    const [theme, setTheme] = useState(() => localStorage.getItem('rb_theme') || 'std');
    const [notif, setNotif] = useState(() => {
        try {
            const saved = localStorage.getItem('rb_notif');
            return saved ? JSON.parse(saved) : { enabled: true, sound: true, global: 2.0, pairs: {} };
        } catch (e) { return { enabled: true, sound: true, global: 2.0, pairs: {} }; }
    });
    const [toasts, setToasts] = useState([]);
    const [histConfig, setHistConfig] = useState(null);

    const [authUser, setAuthUser] = useState(() => {
        try {
            const saved = localStorage.getItem('rb_user');
            return saved ? JSON.parse(saved) : null;
        } catch { return null; }
    });
    const [jwt, setJwt] = useState(() => localStorage.getItem('rb_jwt') || '');
    const [showLogin, setShowLogin] = useState(false);

    const handleLogout = async () => {
        try {
            if (jwt) await authApi.logout(jwt);
        } catch { }
        setAuthUser(null);
        setJwt('');
        localStorage.removeItem('rb_user');
        localStorage.removeItem('rb_jwt');
        localStorage.removeItem('rb_api_keys'); // очищаем ключи при выходе
        setApiKeys(null);
        setView('scanner');
        addToast('👋 Вы вышли из системы');
    };

    const handleAuthSuccess = (userData, userJwt) => {
        setAuthUser(userData);
        setJwt(userJwt);
        localStorage.setItem('rb_user', JSON.stringify(userData));
        localStorage.setItem('rb_jwt', userJwt);
        setShowLogin(false);
        addToast(`✅ Добро пожаловать, ${userData.first_name}!`);
        // API ключи бирж остаются в localStorage (они несекретны, см. замечания в UI)
        if (userData.api_keys) {
            setApiKeys(userData.api_keys);
            localStorage.setItem('rb_api_keys', JSON.stringify(userData.api_keys));
        }
    };

    const playBeep = useCallback(() => {
        if (!notif.sound) return;
        try {
            const ctx = new (window.AudioContext || window.webkitAudioContext)();
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.connect(gain);
            gain.connect(ctx.destination);
            osc.type = 'sine';
            osc.frequency.setValueAtTime(880, ctx.currentTime);
            gain.gain.setValueAtTime(0.1, ctx.currentTime);
            gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.1);
            osc.start();
            osc.stop(ctx.currentTime + 0.1);
        } catch (e) { }
    }, [notif.sound]);

    useEffect(() => {
        twemoji.parse(document.body, { folder: 'svg', ext: '.svg' });
    }, [view, toasts]);

    useEffect(() => {
        localStorage.setItem('rb_favs', JSON.stringify([...favorites]));
    }, [favorites]);

    useEffect(() => {
        localStorage.setItem('rb_tab', tab);
    }, [tab]);

    useEffect(() => {
        localStorage.setItem('rb_mins', minS.toString());
    }, [minS]);

    useEffect(() => {
        localStorage.setItem('rb_filters', JSON.stringify(filters));
    }, [filters]);

    useEffect(() => {
        localStorage.setItem('rb_watchlist', JSON.stringify([...watchlist]));
    }, [watchlist]);

    useEffect(() => {
        localStorage.setItem('rb_directions', JSON.stringify(directions));
    }, [directions]);

    useEffect(() => {
        localStorage.setItem('rb_notif', JSON.stringify(notif));
    }, [notif]);

    useEffect(() => {
        localStorage.setItem('rb_theme', theme);
        document.body.className = `theme-${theme}`;
    }, [theme]);

    // ─── Auth Persistence & Auto-Login Logic ───
    useEffect(() => {
        const verifyAuth = async () => {
            // 1. Попытка восстановить из localStorage
            const storedJwt = localStorage.getItem('rb_jwt');
            if (storedJwt) {
                try {
                    const me = await authApi.me(storedJwt);
                    if (me && me.id) {
                        setAuthUser(me);
                        setJwt(storedJwt);
                        if (me.api_keys) setApiKeys(me.api_keys);
                        return; // Сессия восстановлена
                    }
                } catch (e) {
                    console.error('Session restore failed', e);
                }
            }

            // 2. Проверка URL на возврат из Telegram Widget Popup (?tgAuthResult=BASE64)
            const params = new URLSearchParams(window.location.search);
            const tgAuthResult = params.get('tgAuthResult');

            if (tgAuthResult && tgAuthResult !== '1') {
                // Telegram передаёт BASE64-encoded JSON с данными пользователя
                console.log('[Auth] tgAuthResult detected');
                try {
                    const userData = JSON.parse(atob(tgAuthResult));
                    const verified = await authApi.widget(userData);

                    if (verified.jwt && verified.user) {
                        console.log('[Auth] Widget login success:', verified.user.first_name);
                        handleAuthSuccess(verified.user, verified.jwt);
                        window.history.replaceState({}, document.title, window.location.pathname);
                        return;
                    } else {
                        addToast('⚠️ Ошибка авторизации через Telegram');
                    }
                } catch (e) {
                    console.error('[Auth] tgAuthResult error:', e);
                    addToast('⚠️ Ошибка обработки данных авторизации');
                }
                // Очищаем параметр из URL даже при ошибке
                window.history.replaceState({}, document.title, window.location.pathname);
            }

            // 2b. Старый формат токена бота (обратная совместимость)

            const urlToken = params.get('token');
            if (urlToken) {
                console.log('[Auth] URL Token detected:', urlToken);
                try {
                    const verified = await authApi.verify(urlToken);
                    if (verified.jwt && verified.user) {
                        console.log('[Auth] URL Token login success:', verified.user.first_name);
                        handleAuthSuccess(verified.user, verified.jwt);
                        window.history.replaceState({}, document.title, window.location.pathname);
                        return;
                    } else {
                        addToast('⚠️ Ошибка входа по ссылке');
                    }
                } catch (e) {
                    addToast('⚠️ Ошибка соединения при входе');
                }
            }

            // 3. Если мы внутри Telegram Mini App — пробуем бесшовный вход
            const tgInitData = window.Telegram?.WebApp?.initData;
            if (tgInitData) {
                try {
                    // Инициализируем временный токен для связки
                    const init = await authApi.init();
                    if (init.token) {
                        const verified = await authApi.verify(init.token, tgInitData);
                        if (verified.jwt && verified.user) {
                            handleAuthSuccess(verified.user, verified.jwt);
                        }
                    }
                } catch (e) {
                    console.error('TWA Auto-login failed', e);
                }
            }
        };

        verifyAuth();
    }, []);

    // esbuild автоматически склеит api.js + components.js + app.js
    const addToast = useCallback((msg) => {
        const id = Date.now();
        setToasts(prev => [...prev, { id, msg }]);
        setTimeout(() => setToasts(prev => prev.filter(t => t.id !== id)), 5000);
    }, []);

    const toggleFav = useCallback((sym) => {
        setFavorites(prev => {
            const next = new Set(prev);
            if (next.has(sym)) next.delete(sym);
            else next.add(sym);
            return next;
        });
    }, []);

    const loadFull = useCallback(async () => {
        try {
            const [bnR, bbR, fundR] = await Promise.allSettled([
                fetchBinance(), fetchBybit(), fetchFundingOnly()
            ]);

            setAllData({
                bn: bnR.value || null,
                bb: bbR.value || { data: new Map() },
                bnFund: fundR.value?.bnF || new Map(),
                bbFund: fundR.value?.bbF || new Map(),
            });
            setLoading(false);
            setCd(REFRESH);
        } catch (e) { console.error("Load error", e); }
    }, []);

    const processed = useMemo(() => {
        if (!allData) return [];
        const fallbackMinS = parseFloat(minS);
        let items = computeSpreads(allData, isNaN(fallbackMinS) ? 0 : fallbackMinS, favorites, filters, searchTicker);
        if (tab === 'fav') {
            items = items.filter(i => i.isFav);
        }
        return items;
    }, [allData, minS, favorites, filters, searchTicker, tab]);

    useEffect(() => {
        loadFull();
        const t1 = setInterval(loadFull, REFRESH * 1000);
        const t2 = setInterval(() => setCd(c => Math.max(0, c - 1)), 1000);

        const tFund = setInterval(async () => {
            try {
                const { bnF, bbF } = await fetchFundingOnly();
                setAllData(prev => prev ? { ...prev, bnFund: bnF, bbFund: bbF } : prev);
            } catch (e) { }
        }, FUNDING_REFRESH * 1000);

        return () => { clearInterval(t1); clearInterval(t2); clearInterval(tFund); };
    }, [loadFull]);

    const sorted = useMemo(() => {
        let list = [...processed];
        list.sort((a, b) => {
            if (tab === 'all') {
                if (a.isFav && !b.isFav) return -1;
                if (!a.isFav && b.isFav) return 1;
            }

            if (sort === 'funding') {
                const diffA = Math.abs((a.bnFund?.rate || 0) - (a.bbFund?.rate || 0));
                const diffB = Math.abs((b.bnFund?.rate || 0) - (b.bbFund?.rate || 0));
                return diffB - diffA;
            }
            return b.spread - a.spread;
        });
        return list;
    }, [processed, sort, tab, searchTicker]);

    const lastNotified = useRef(new Map());
    useEffect(() => {
        if (!notif.enabled || !processed.length) return;

        processed.forEach(item => {
            const threshold = notif.pairs[item.symbol] || notif.global;
            if (item.spread >= threshold) {
                const now = Date.now();
                const last = lastNotified.current.get(item.symbol) || 0;
                if (now - last > 300000) {
                    addToast(`🚀 Сигнал: ${item.symbol} спред ${item.spread.toFixed(2)}%!`);
                    playBeep();
                    lastNotified.current.set(item.symbol, now);
                }
            }
        });
    }, [processed, notif, addToast, playBeep]);

    const user = window.Telegram?.WebApp?.initDataUnsafe?.user || { id: 123456, first_name: 'Трейдер', username: 'trader' };
    const refLink = `https://t.me/RaskorBot?start=${user.id}`;

    const best = sorted[0];

    return (
        <>
            <div className="toast-cont">
                {toasts.map(t => <div key={t.id} className="toast">{t.msg}</div>)}
            </div>

            <header className="hdr">
                <div className="hdr-in">
                    <div className="logo" onClick={() => setView('scanner')} style={{ cursor: 'pointer' }}>РасКорбек</div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <button className="hdr-search-btn" style={{ borderColor: 'var(--red)', color: 'var(--red)' }} onClick={() => window.location.href = window.location.pathname + '?nocache=' + new Date().getTime()}>
                            <Icon name="RefreshCw" size={14} />
                            <span className="p-val" style={{ marginLeft: 4 }}>Сброс кэша</span>
                        </button>

                        <button className="hdr-port-btn" onClick={() => setView('portfolio')}>
                            <Icon name="Briefcase" size={14} />
                            <span className="p-val">{watchlist.size > 0 ? `${watchlist.size} пар` : 'Торговля'}</span>
                        </button>

                        <div className="hdr-ticker-search">
                            <Icon name="Search" size={14} className="hts-icon" />
                            <input
                                type="text"
                                placeholder="Поиск тикера..."
                                value={searchTicker}
                                onChange={e => setSearchTicker(e.target.value.toUpperCase())}
                            />
                            {searchTicker && (
                                <button className="hts-clear" onClick={() => setSearchTicker('')}>
                                    <Icon name="X" size={12} />
                                </button>
                            )}
                        </div>

                        <button className="hdr-search-btn" onClick={() => setHistConfig({ symbol: 'BTCUSDT' })}>
                            <Icon name="Search" size={14} />
                            <span>Поиск фандинга</span>
                        </button>

                        <div className="hdr-account">
                            <div className="hdr-prof-btn" onClick={!authUser ? () => setShowLogin(true) : undefined} style={!authUser ? { cursor: 'pointer' } : {}}>
                                <Icon name="User" size={16} />
                                <span style={{ fontSize: 11 }}>{authUser ? (authUser.first_name || 'Профиль') : 'Войти'}</span>
                            </div>
                            {authUser && (
                                <div className="dropdown">
                                    <div className={`dd-item ${view === 'profile' ? 'active' : ''}`} onClick={() => setView('profile')}>
                                        <span className="dd-icon"><Icon name="User" size={16} /></span>
                                        <span>Личный кабинет</span>
                                    </div>
                                    <div className="dd-item" onClick={() => { setView('profile'); setTimeout(() => { const el = document.getElementById('notif-settings'); if (el) el.scrollIntoView({ behavior: 'smooth' }); }, 100); }}>
                                        <span className="dd-icon"><Icon name="Bell" size={16} /></span>
                                        <span>Уведомления</span>
                                    </div>
                                    <div className="dd-item" onClick={() => { setView('profile'); setTimeout(() => { const el = document.getElementById('ref-program'); if (el) el.scrollIntoView({ behavior: 'smooth' }); }, 100); }}>
                                        <span className="dd-icon"><Icon name="Gem" size={16} /></span>
                                        <span>Реферальная программа</span>
                                    </div>
                                    <div className="dd-item" style={{ color: 'var(--red)' }} onClick={handleLogout}>
                                        <span className="dd-icon"><Icon name="LogOut" size={16} /></span>
                                        <span>Выйти</span>
                                    </div>
                                </div>
                            )}
                        </div>
                    </div>
                </div>
            </header>

            {showLogin && <LoginModal onSuccess={handleAuthSuccess} onClose={() => setShowLogin(false)} />}

            {view === 'portfolio' ? (
                <PortfolioView
                    allData={allData}
                    watchlist={watchlist}
                    setWatchlist={setWatchlist}
                    directions={directions}
                    setDirections={setDirections}
                    apiKeys={apiKeys}
                    setApiKeys={setApiKeys}
                    jwt={jwt}
                    user={authUser}
                    onBack={() => setView('scanner')}
                />
            ) : view === 'profile' ? (
                <div className="prof-cont">
                    <div className="pcard">
                        <div className="pcard-h">
                            <Icon name="User" size={18} className="mr-2" />
                            <span>Профиль инвестора</span>
                        </div>
                        <div className="prow"><span className="prow-l">Имя:</span><span className="prow-v">{user.first_name}</span></div>
                        <div className="prow"><span className="prow-l">Username:</span><span className="prow-v">@{user.username || '—'}</span></div>
                        <div className="prow"><span className="prow-l">Telegram ID:</span><span className="prow-v">{user.id}</span></div>
                        <div className="prow"><span className="prow-l">Тариф:</span><span className="prow-v" style={{ color: 'var(--orange)' }}>Senior Architect (Pro)</span></div>
                    </div>

                    <div className="pcard">
                        <div className="pcard-h">
                            <Icon name="Palette" size={18} className="mr-2" />
                            <span>Цветовая схема</span>
                        </div>
                        <div className="theme-grid">
                            {[
                                { id: 'std', n: 'Классика', c: ['#10c89b', '#f7525f'] },
                                { id: 'mono', n: 'Минимализм', c: ['#fff', '#666'] },
                                { id: 'contrast', n: 'Суперконтраст', c: ['#0f0', '#f0f'] },
                                { id: 'berry', n: 'Малиновый закат', c: ['#ff7eb3', '#7a82ab'] },
                                { id: 'night', n: 'Изумрудная ночь', c: ['#2ecc71', '#27ae60'] },
                                { id: 'glacial', n: 'Арктика', c: ['#3498db', '#e74c3c'] },
                                { id: 'scalp', n: 'Терминал трейдера', c: ['#3fb950', '#f85149'] },
                                { id: 'sero', n: 'Лазурный неон', c: ['#22d3ee', '#f43f5e'] },
                                { id: 'cyber', n: 'Неоновый город', c: ['#00f5ff', '#ff00ff'] },
                                { id: 'gold', n: 'Премиум', c: ['#d4af37', '#8b7d4b'] },
                            ].map(t => (
                                <div key={t.id} className={`theme-opt ${theme === t.id ? 'active' : ''}`} onClick={() => setTheme(t.id)}>
                                    <div className="t-pre">
                                        <div style={{ background: t.c[0] }} />
                                        <div style={{ background: t.c[1] }} />
                                    </div>
                                    <span className="t-name">{t.n}</span>
                                </div>
                            ))}
                        </div>
                    </div>

                    <div className="pcard" id="ref-program">
                        <div className="pcard-h">
                            <Icon name="Gem" size={18} className="mr-2" />
                            <span>Реферальная программа</span>
                        </div>
                        <div className="prow"><span className="prow-l">Приглашено:</span><span className="prow-v">0 чел.</span></div>
                        <div className="prow"><span className="prow-l">Заработано:</span><span className="prow-v">0.00 USDT</span></div>
                        <div className="ref-box">
                            <div className="prow-l" style={{ marginBottom: 4, fontSize: 11 }}>Ваша ссылка:</div>
                            <div className="ref-url">{refLink}</div>
                            <button className="btn-copy" onClick={() => {
                                navigator.clipboard.writeText(refLink);
                                addToast("✅ Ссылка скопирована!");
                            }}>Копировать ссылку</button>
                        </div>
                    </div>

                    <div className="pcard" id="notif-settings">
                        <div className="pcard-h">
                            <Icon name="Bell" size={18} className="mr-2" />
                            <span>Уведомления (On-screen)</span>
                        </div>
                        <div className="prow">
                            <span className="prow-l">Включить уведомления</span>
                            <label className="switch">
                                <input type="checkbox" checked={notif.enabled} onChange={e => setNotif(prev => ({ ...prev, enabled: e.target.checked }))} />
                                <span className="slider"></span>
                            </label>
                        </div>
                        <div className="prow">
                            <span className="prow-l">Звуковой сигнал</span>
                            <label className="switch">
                                <input type="checkbox" checked={notif.sound} onChange={e => setNotif(prev => ({ ...prev, sound: e.target.checked }))} />
                                <span className="slider"></span>
                            </label>
                        </div>
                        <div className="prow">
                            <span className="prow-l">Глобальный порог спреда</span>
                            <div className="notif-in-wrap">
                                <input type="number" step="0.1" value={notif.global} onChange={e => setNotif(prev => ({ ...prev, global: parseFloat(e.target.value) }))} style={{ width: 40, background: 'transparent', border: 'none', color: '#fff', fontSize: 12, outline: 'none' }} />
                                <span style={{ fontSize: 11, color: 'var(--dim)' }}>%</span>
                            </div>
                        </div>

                        <div style={{ marginTop: 12 }}>
                            <div className="prow-l" style={{ fontSize: 11, marginBottom: 8 }}>Индивидуальные пороги (Избранное):</div>
                            {[...favorites].map(sym => (
                                <div key={sym} className="notif-row">
                                    <span className="notif-sym">{sym}</span>
                                    <div className="notif-in-wrap">
                                        <input type="number" step="0.1"
                                            placeholder={notif.global}
                                            value={notif.pairs[sym] || ''}
                                            onChange={e => {
                                                const val = e.target.value;
                                                setNotif(prev => {
                                                    const nextPairs = { ...prev.pairs };
                                                    if (val === '') delete nextPairs[sym];
                                                    else nextPairs[sym] = parseFloat(val);
                                                    return { ...prev, pairs: nextPairs };
                                                });
                                            }}
                                            style={{ width: 40, background: 'transparent', border: 'none', color: '#fff', fontSize: 12, outline: 'none' }}
                                        />
                                        <span style={{ fontSize: 11, color: 'var(--dim)' }}>%</span>
                                    </div>
                                </div>
                            ))}
                            {favorites.size === 0 && <div className="prow-l" style={{ fontSize: 11, opacity: 0.5 }}>Добавьте пары в избранное для настройки</div>}
                        </div>
                    </div>

                    <button className="back-to-scanner" onClick={() => setView('scanner')}>
                        <Icon name="ArrowLeft" size={16} />
                        Вернуться к сканеру
                    </button>
                </div>
            ) : (
                <>
                    <div className="stats">
                        <div className="stats-in">
                            <div className="st">
                                <div className="st-l">Сигналов</div>
                                <div className="st-v" style={{ color: 'var(--orange)' }}>
                                    <Icon name="Zap" size={16} className="mr-1" />
                                    {sorted.length}
                                </div>
                            </div>
                            <div className="st">
                                <div className="st-l">Лучший спред</div>
                                <div className="st-v" style={{ color: 'var(--green)' }}>
                                    <Icon name="TrendingUp" size={16} className="mr-1" />
                                    {best ? best.spread.toFixed(2) + '%' : '—'}
                                </div>
                            </div>
                            <div className="st">
                                <div className="st-l">Лучшая пара</div>
                                <div className="st-v">
                                    <Icon name="Coins" size={16} className="mr-1" />
                                    {best ? best.symbol : '—'}
                                </div>
                            </div>
                            <div className="st">
                                <div className="st-l">Биржи</div>
                                <div className="st-v">
                                    <Icon name="Shuffle" size={16} className="mr-1" />
                                    BINANCE × BYBIT
                                </div>
                            </div>
                        </div>
                    </div>

                    <div className="ctrl">
                        <div className="ctrl-box">
                            <div className="ctrl-l">Сортировка</div>
                            <div style={{ display: 'flex', gap: '8px' }}>
                                {[['spread', '💹 По спреду'], ['funding', '💰 По разнице фандинга']].map(([k, l]) => (
                                    <button key={k} className={`sort-btn ${sort === k ? 'on' : ''}`} onClick={() => setSort(k)}>{l}</button>
                                ))}
                            </div>
                        </div>
                        <div className="ctrl-box">
                            <div className="ctrl-l">Вкладка</div>
                            <div className="ctrl-tab">
                                <div className={`tab-btn ${tab === 'all' ? 'active' : ''}`} onClick={() => setTab('all')}>Все</div>
                                <div className={`tab-btn ${tab === 'fav' ? 'active' : ''}`} onClick={() => setTab('fav')}>Избранное ({favorites.size})</div>
                            </div>
                        </div>

                        <div className="ctrl-box">
                            <div className="ctrl-l">Мин. Спред (%)</div>
                            <input type="number" step="0.1" min="0" value={minS} onChange={e => setMinS(e.target.value)} className="ctrl-in" />
                        </div>

                        <div className="ctrl-box">
                            <div className="ctrl-l">Макс. убыток по Фандингу (%)</div>
                            <input type="number" step="0.1" max="0" value={filters.minFundingBenefit} onChange={e => setFilters(p => { const val = parseFloat(e.target.value); return { ...p, minFundingBenefit: isNaN(val) ? -0.3 : val }; })} className="ctrl-in" />
                        </div>
                        <div className="rbadge">
                            <span>Обновление цен через {cd}с</span>
                            <button className="rbtn" onClick={loadFull}>↻</button>
                        </div>
                    </div>

                    {loading ? (
                        <div className="empty"><div className="spinner" /><div>Анализируем рынки (Объем &gt; $5 млн)...</div></div>
                    ) : sorted.length === 0 ? (
                        <div className="empty"><div style={{ fontSize: 28, marginBottom: 8 }}>🔍</div>Раскоров &ge; {parseFloat(minS) || 0}% не найдено</div>
                    ) : (
                        <div className="grid">
                            {processed.length > 0 ? (
                                sorted.map(item => (
                                    <Card key={item.symbol} item={item} onOpenTV={setTvSymbol} onToggleFav={toggleFav} onOpenHist={setHistConfig} />
                                ))
                            ) : (
                                <div className="empty-state">
                                    {tab === 'fav' ? 'У вас пока нет избранных пар' : 'Нет подходящих раскоров'}
                                </div>
                            )}
                        </div>
                    )}
                </>
            )}

            {histConfig && <FundingHistoryModal config={histConfig} onClose={() => setHistConfig(null)} />}
            {tvSymbol && <TVModal symbol={tvSymbol} theme={theme} onClose={() => setTvSymbol(null)} allData={allData} />}
        </>
    );
}

const root = createRoot(document.getElementById('root'));
root.render(<App />);
