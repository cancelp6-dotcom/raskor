import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import * as lucide from 'lucide';
import { authApi, AUTH_API_URL, fetchKlines, fetchBnPositions, fetchBbPositions, matchArbPairs, computeSpreads, fmtP, EXCHANGES, fetchBnFunding, fetchBbFunding, fetchDetailedIncomeBn, fetchDetailedIncomeBb, fetchFundingOnly } from './api.js';


// ─── LoginModal ───────────────────────────────────────────────────────────────
export function LoginModal({ onSuccess, onClose }) {
    const [stage, setStage] = useState('idle');   // 'idle' | 'pending' | 'success'
    const [deepLink, setDeepLink] = useState('');
    const [error, setError] = useState('');
    const pollRef = useRef(null);

    const stopPolling = () => { if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; } };

    useEffect(() => () => stopPolling(), []);

    const handleLogin = async () => {
        setError('');
        setStage('pending');
        try {
            // ── Seamless Mini App Auth (Telegram WebApp) ──
            const tgInitData = window.Telegram?.WebApp?.initData || '';
            if (tgInitData) {
                const resp = await authApi.init();
                if (!resp.token) throw new Error('Нет ответа от сервера');
                try {
                    const verified = await authApi.verify(resp.token, tgInitData);
                    if (verified.jwt && verified.user) {
                        setStage('success');
                        setTimeout(() => { onSuccess(verified.user, verified.jwt); }, 1000);
                        return;
                    }
                } catch (e) { /* fallback к боту */ }
            }

            // ── Bot Deep Link + Polling ──
            const resp = await authApi.init();
            if (!resp.token || !resp.deepLink) throw new Error('Нет ответа от сервера');

            setDeepLink(resp.deepLink);
            window.open(resp.deepLink, '_blank');

            // Поллинг каждые 2 секунды — ждём подтверждения в боте
            pollRef.current = setInterval(async () => {
                try {
                    const s = await authApi.status(resp.token);
                    if (s.status === 'confirmed') {
                        stopPolling();
                        const verified = await authApi.verify(resp.token);
                        if (verified.jwt && verified.user) {
                            setStage('success');
                            setTimeout(() => { onSuccess(verified.user, verified.jwt); }, 1000);
                        } else {
                            setError('Ошибка верификации. Попробуйте ещё раз.');
                            setStage('idle');
                        }
                    } else if (s.status === 'expired') {
                        stopPolling();
                        setError('Ссылка истекла. Попробуйте снова.');
                        setStage('idle');
                    }
                } catch (e) { /* тихая ошибка поллинга */ }
            }, 2000);

        } catch (e) {
            stopPolling();
            setStage('idle');
            setError(`Ошибка: ${e.message}`);
        }
    };

    const handleCancel = () => { stopPolling(); setStage('idle'); setDeepLink(''); };

    return (
        <div className="auth-overlay" onClick={(e) => { if (e.target === e.currentTarget) { handleCancel(); onClose(); } }}>
            <div className="auth-modal">
                <div className="auth-title">Войти в Раскорбек</div>
                <div className="auth-sub">Авторизация через Telegram — безопасно и без пароля</div>

                {stage === 'idle' && (
                    <>
                        <button className="auth-tg-btn" onClick={handleLogin}>
                            Войти через Telegram
                        </button>
                        {error && <div style={{ color: 'var(--red)', fontSize: 12, marginTop: 8 }}>{error}</div>}
                        <button className="auth-cancel" onClick={onClose}>Отмена</button>
                    </>
                )}

                {stage === 'pending' && (
                    <div className="auth-spinner-wrap">
                        <div className="spinner" style={{ width: 32, height: 32 }} />
                        <div className="auth-status-text">Ожидаем подтверждения в Telegram...</div>
                        <div style={{ fontSize: 11, color: 'var(--dim)', marginTop: 4 }}>
                            Нажмите кнопку в боте <strong>@raskorbek_bot</strong>
                        </div>
                        {deepLink && (
                            <a href={deepLink} target="_blank" rel="noreferrer"
                                style={{ fontSize: 11, color: 'var(--accent)', marginTop: 8, display: 'block' }}>
                                Открыть бота снова
                            </a>
                        )}
                        <button className="auth-cancel" style={{ marginTop: 12 }} onClick={handleCancel}>Отмена</button>
                    </div>
                )}

                {stage === 'success' && (
                    <div className="auth-success">
                        <div className="auth-success-icon">✅</div>
                        <div style={{ fontWeight: 700, color: 'var(--green)' }}>Вы вошли!</div>
                    </div>
                )}
            </div>
        </div>
    );
}


// --- Premium UI Helpers ---

export const Toast = ({ message, visible }) => {
    if (!visible) return null;
    return (
        <div className="toast-wrap">
            <div className="toast-in">
                <Icon name="CheckCircle2" size={14} style={{ marginRight: 6 }} />
                {message}
            </div>
        </div>
    );
};

export const Icon = ({ name, size = 18, color = 'currentColor', strokeWidth = 2, className = '' }) => {
    const iconData = lucide.icons[name];
    if (!iconData) return null;

    const [width, height, children, , viewBox] = iconData;

    const renderNode = (node, key) => {
        if (!node || !Array.isArray(node)) return null;
        const Tag = node[0];
        const attrs = node[1] || {};
        const nodeChildren = node[2] || [];

        return (
            <Tag key={key} {...attrs}>
                {nodeChildren.map((c, i) => renderNode(c, i))}
            </Tag>
        );
    };

    const rootChildren = (typeof iconData[0] === 'string' && iconData[0] === 'svg') ? iconData[2] : iconData;

    return (
        <svg
            width={size}
            height={size}
            viewBox="0 0 24 24"
            fill="none"
            stroke={color}
            strokeWidth={strokeWidth}
            strokeLinecap="round"
            strokeLinejoin="round"
            className={className}
            style={{ display: 'inline-flex', verticalAlign: 'middle', flexShrink: 0 }}
        >
            {Array.isArray(rootChildren) ? rootChildren.map((c, i) => renderNode(c, i)) : null}
        </svg>
    );
};

const REFRESH = 3;
const CHART_REFRESH = 3;
const FUNDING_REFRESH = 10;

// ─── TVChart Component (Memoized to prevent flickering) ────────────────
const TVChart = React.memo(({ containerId, symbol, exchange, theme }) => {
    useEffect(() => {
        if (!window.TradingView) return;

        const style = getComputedStyle(document.body);
        const bgColor = style.getPropertyValue('--bg').trim() || "#111111";
        const gridColor = style.getPropertyValue('--border').trim() || "#1f1f1f";

        const cont = document.getElementById(containerId);
        if (cont) cont.innerHTML = "";

        const tvSymbol = exchange === 'BINANCE' ? `${symbol}PERP` : `${symbol}.P`;

        new window.TradingView.widget({
            "autosize": true,
            "symbol": `${exchange}:${tvSymbol}`,
            "interval": "1",
            "timezone": "Etc/UTC",
            "theme": "dark",
            "style": "1",
            "locale": "ru",
            "toolbar_bg": bgColor,
            "enable_publishing": false,
            "backgroundColor": bgColor,
            "gridColor": gridColor,
            "hide_top_toolbar": false,
            "hide_legend": false,
            "save_image": false,
            "container_id": containerId,
            "width": "100%",
            "height": "100%"
        });
    }, [containerId, symbol, exchange, theme]);

    return <div id={containerId} style={{ height: '100%', width: '100%' }} />;
});

// ─── TVModal Component (Сплит-графики) ─────────────────────────────────
export function TVModal({ symbol, theme, onClose, allData }) {
    const [maximizedChart, setMaximizedChart] = useState(null);

    const liveItem = useMemo(() => {
        if (!allData) return null;
        const all = computeSpreads(allData, 0, new Set(), undefined, '');
        return all.find(i => i.symbol === symbol) || null;
    }, [allData, symbol]);

    useEffect(() => {
        document.body.style.overflow = 'hidden';
        return () => { document.body.style.overflow = 'unset'; }
    }, []);

    const ChartHeader = ({ title, color, isMax, onToggleMax }) => (
        <div className="tv-chart-header">
            <div className="tv-chart-title" style={{ color: color }}>{title}</div>
            <div className="tv-chart-actions">
                <button className="chart-btn" style={{ display: 'flex', alignItems: 'center', gap: '4px' }} onClick={onToggleMax}>
                    <Icon name={isMax ? 'Minimize2' : 'Maximize2'} size={12} />
                    {isMax ? 'Свернуть' : 'Развернуть'}
                </button>
            </div>
        </div>
    );

    return (
        <div className="modal-overlay" onClick={onClose}>
            <div className="modal-content" onClick={e => e.stopPropagation()}>
                <div className="modal-hdr">
                    <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                        <div className="modal-title">Графики: {symbol.replace('USDT', '')}</div>
                        {liveItem && (
                            <div className="modal-live-spread">
                                <span className="live-tag">LIVE</span>
                                <span className="live-val">{liveItem.spread.toFixed(2)}%</span>
                            </div>
                        )}
                    </div>
                    <button className="modal-close" onClick={onClose}>×</button>
                </div>

                <div className="tv-split-container">
                    {maximizedChart !== 'BB' && (
                        <div className={`tv-chart-box ${maximizedChart === 'BN' ? 'maximized' : ''}`}>
                            <ChartHeader
                                title="Binance Futures"
                                color="#F0B90B"
                                isMax={maximizedChart === 'BN'}
                                onToggleMax={() => setMaximizedChart(maximizedChart === 'BN' ? null : 'BN')}
                            />
                            <div className="tv-chart-frame">
                                <TVChart containerId="tv_bn" symbol={symbol} exchange="BINANCE" theme={theme} />
                            </div>
                        </div>
                    )}

                    {maximizedChart !== 'BN' && (
                        <div className={`tv-chart-box ${maximizedChart === 'BB' ? 'maximized' : ''}`}>
                            <ChartHeader
                                title="Bybit Linear"
                                color="#FF9800"
                                isMax={maximizedChart === 'BB'}
                                onToggleMax={() => setMaximizedChart(maximizedChart === 'BB' ? null : 'BB')}
                            />
                            <div className="tv-chart-frame">
                                <TVChart containerId="tv_bb" symbol={symbol} exchange="BYBIT" theme={theme} />
                            </div>
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
}

// ─── MiniChart SVG Component ───────────────────────────────────────────────────
const INTERVAL_GROUPS = [
    { label: 'Минуты', items: [['1m', '1 мин.'], ['3m', '3 мин.'], ['5m', '5 мин.'], ['15m', '15 мин.'], ['30m', '30 мин.']] },
    { label: 'Часы', items: [['1h', '1 час.'], ['2h', '2 час.'], ['4h', '4 час.'], ['6h', '6 час.'], ['12h', '12 час.']] },
    { label: 'Дни/Нед', items: [['1d', '1 дн.'], ['3d', '3 дн.'], ['1w', '1 нед.'], ['1M', '1 мес.']] }
];

export function MiniChart({ symbol }) {
    const [points, setPoints] = useState(null);
    const [loading, setLoading] = useState(false);
    const [err, setErr] = useState(null);
    const [ivl, setIvl] = useState('1m');
    const [hoverIdx, setHoverIdx] = useState(null);
    const [isVisible, setIsVisible] = useState(false);
    const observerRef = useRef(null);

    useEffect(() => {
        const observer = new IntersectionObserver(
            ([entry]) => {
                if (entry.isIntersecting) {
                    setIsVisible(true);
                    observer.disconnect();
                }
            },
            { rootMargin: '200px' }
        );
        if (observerRef.current) observer.observe(observerRef.current);
        return () => observer.disconnect();
    }, []);

    const load = useCallback(async (interval, isBackground = false) => {
        if (!isBackground) { setLoading(true); setErr(null); }
        try {
            const data = await fetchKlines(symbol, interval);
            setPoints(data);
        }
        catch (e) { if (!isBackground) setErr('Не удалось загрузить историю'); }
        finally { if (!isBackground) setLoading(false); }
    }, [symbol]);

    useEffect(() => {
        if (!isVisible) return; // Wait until visible

        let isMounted = true;
        const fetchWrapper = async (bg = false) => {
            if (!isMounted) return;
            await load(ivl, bg);
        };

        fetchWrapper();
        const timer = setInterval(() => fetchWrapper(true), CHART_REFRESH * 1000);

        return () => {
            isMounted = false;
            clearInterval(timer);
        };
    }, [load, ivl, isVisible]);

    const handleMouseMove = (e) => {
        if (!points || points.length < 2) return;
        const rect = e.currentTarget.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const w = rect.width;
        const PAD = 4;
        const usableW = w - PAD * 2;
        let relativeX = (x - PAD) / usableW;
        relativeX = Math.max(0, Math.min(1, relativeX));

        const idx = Math.round(relativeX * (points.length - 1));
        setHoverIdx(idx);
    };

    const handleMouseLeave = () => setHoverIdx(null);

    if (!isVisible || loading) return (
        <div className="chart-wrap" ref={observerRef}>
            <div className="chart-loading">
                <div className="spinner" style={{ width: 14, height: 14, display: 'inline-block', marginRight: 8, verticalAlign: 'middle' }} />
                Ожидание данных...
            </div>
        </div>
    );

    if (err) return (
        <div className="chart-wrap">
            <div className="chart-err">{err}</div>
        </div>
    );

    const W = 280, H = 80, PAD = 4;
    let svgContent = null;

    if (points && points.length > 1) {
        const vals = points.flatMap(p => [p.pct_bn, p.pct_bb]);
        const minV = Math.min(...vals), maxV = Math.max(...vals);
        const rangeV = maxV - minV || 0.001;
        const toX = i => PAD + (i / (points.length - 1)) * (W - PAD * 2);
        const toY = v => PAD + (1 - (v - minV) / rangeV) * (H - PAD * 2);

        const line = (key) => points.map((p, i) =>
            `${i === 0 ? 'M' : 'L'}${toX(i).toFixed(1)},${toY(p[key]).toFixed(1)}`
        ).join(' ');

        svgContent = (
            <svg width="100%" viewBox={`0 0 ${W} ${H}`} style={{ display: 'block' }} className="svg-interactive" onMouseMove={handleMouseMove} onMouseLeave={handleMouseLeave}>
                {[-0.05, -0.025, 0, 0.025, 0.05].map(v => (
                    <line key={v} x1={PAD} x2={W - PAD} y1={toY(v)} y2={toY(v)} stroke={v === 0 ? '#444' : '#1e1e1e'} strokeWidth={v === 0 ? '0.8' : '0.5'} strokeDasharray={v === 0 ? '4,3' : 'none'} pointerEvents="none" />
                ))}

                <path d={line('pct_bn')} fill="none" stroke="var(--yellow)" strokeWidth="1.2" pointerEvents="none" />
                <path d={line('pct_bb')} fill="none" stroke="var(--orange)" strokeWidth="1.2" pointerEvents="none" />

                <path d={`${line('pct_bn')} ${points.map((p, i) => `${i === points.length - 1 ? 'L' : ''}${toX(points.length - 1 - i).toFixed(1)},${toY(points[points.length - 1 - i].pct_bb).toFixed(1)}`).join(' ')}`}
                    fill="var(--orange)" fillOpacity="0.06" stroke="none" pointerEvents="none" />

                {hoverIdx !== null && points[hoverIdx] && (
                    <g pointerEvents="none">
                        <line x1={toX(hoverIdx)} x2={toX(hoverIdx)} y1={0} y2={H} stroke="var(--text)" strokeWidth="1" strokeDasharray="2,2" opacity="0.4" />
                        <circle cx={toX(hoverIdx)} cy={toY(points[hoverIdx].pct_bn)} r="2.5" fill="var(--yellow)" />
                        <circle cx={toX(hoverIdx)} cy={toY(points[hoverIdx].pct_bb)} r="2.5" fill="var(--orange)" />

                        <g transform={`translate(${toX(hoverIdx) < W / 2 ? toX(hoverIdx) + 8 : toX(hoverIdx) - 88}, 5)`}>
                            <rect width="80" height="42" fill="var(--surface)" fillOpacity="0.9" stroke="var(--border)" strokeWidth="1" rx="4" />
                            <text x="5" y="12" fill="var(--dim)" fontSize="8">
                                {new Date(points[hoverIdx].ts).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}
                            </text>
                            <text x="5" y="24" fill="var(--yellow)" fontSize="9" fontWeight="600">BN: {points[hoverIdx].pct_bn > 0 ? '+' : ''}{points[hoverIdx].pct_bn.toFixed(3)}%</text>
                            <text x="5" y="36" fill="var(--orange)" fontSize="9" fontWeight="600">BB: {points[hoverIdx].pct_bb > 0 ? '+' : ''}{points[hoverIdx].pct_bb.toFixed(3)}%</text>
                        </g>
                    </g>
                )}
                <rect x="0" y="0" width={W} height={H} fill="transparent" />
            </svg>
        );
    } else if (!loading) {
        svgContent = (
            <div className="chart-empty">
                <Icon name="BarChart3" size={16} color="var(--muted)" style={{ marginBottom: 6 }} />
                <div>Нет данных для спреда</div>
            </div>
        );
    }

    return (
        <div className="chart-wrap" ref={observerRef}>
            <div className="chart-legend">
                <span><i style={{ background: 'var(--yellow)' }} /> Binance</span>
                <span><i style={{ background: 'var(--orange)' }} /> Bybit</span>
                <span style={{ marginLeft: 'auto' }}>
                    <select
                        className="chart-btn ivl-select"
                        value={ivl}
                        onChange={e => setIvl(e.target.value)}
                    >
                        {INTERVAL_GROUPS.map(g => (
                            <optgroup key={g.label} label={g.label}>
                                {g.items.map(([v, l]) => (
                                    <option key={v} value={v}>{l}</option>
                                ))}
                            </optgroup>
                        ))}
                    </select>
                </span>
            </div>
            {svgContent}
        </div>
    );
}

// ─── Countdown Hook ────────────────────────────────────────────────────────────
export function Countdown({ nextTime, interval }) {
    const [str, setStr] = useState('—');
    useEffect(() => {
        if (!nextTime) { setStr('—'); return; }
        const tick = () => {
            const diff = nextTime - Date.now();
            if (diff <= 0) { setStr('00:00:00'); return; }
            const h = Math.floor(diff / 3600000).toString().padStart(2, '0');
            const m = Math.floor((diff % 3600000) / 60000).toString().padStart(2, '0');
            const s = Math.floor((diff % 60000) / 1000).toString().padStart(2, '0');
            setStr(`${h}:${m}:${s}`);
        };
        tick();
        const t = setInterval(tick, 1000);
        return () => clearInterval(t);
    }, [nextTime]);
    return <span>{str} {interval ? `(${interval} ч)` : ''}</span>;
}

// ─── DevBar Component ─────────────────────────────────────────────────────────
export function DevBar({ devs }) {
    const excs = Object.keys(devs).sort((a, b) => devs[a] - devs[b]);
    const maxAbs = Math.max(...Object.values(devs).map(Math.abs), 0.01);

    return (
        <div className="devs">
            <div className="dev-title">Отклонение от Fair Price</div>
            {excs.map(exc => {
                const pct = devs[exc];
                const cfg = EXCHANGES[exc];
                const barW = Math.min(49, (Math.abs(pct) / maxAbs) * 49);
                const isPos = pct > 0;
                return (
                    <div key={exc} className="dev-row">
                        <div className="dev-name" style={{ color: cfg.color }}>{cfg.name}</div>
                        <div className="dev-bar-wrap">
                            <div className="dev-center" />
                            <div className="dev-bar" style={{
                                width: barW + '%',
                                background: isPos ? 'var(--red)' : 'var(--green)',
                                [isPos ? 'left' : 'right']: '50%',
                                [isPos ? 'right' : 'left']: 'auto',
                            }} />
                        </div>
                        <div className="dev-pct" style={{ color: isPos ? 'var(--red)' : 'var(--green)' }}>
                            {pct >= 0 ? '+' : ''}{pct.toFixed(3)}%
                        </div>
                    </div>
                );
            })}
        </div>
    );
}

// ─── FundingHistoryModal (История начислений) ──────────────────────────────────
export function FundingHistoryModal({ config, onClose }) {
    const initialSym = (typeof config === 'string' ? config : config?.symbol) || 'BTCUSDT';
    const initialDir = (config?.buyExc === 'BYBIT' || config?.dir === 'BB_LONG') ? 'BB_LONG' : 'BN_LONG';

    const [sym, setSym] = useState(initialSym);
    const [dir, setDir] = useState(initialDir);
    const [hist, setHist] = useState([]);
    const [loading, setLoading] = useState(false);

    const loadHist = useCallback(async (target, currentDir) => {
        setLoading(true);
        try {
            const upTarget = target.toUpperCase().endsWith('USDT') ? target.toUpperCase() : target.toUpperCase() + 'USDT';
            const LIMIT = 200;
            const [bnR, bbR] = await Promise.all([
                fetch(`https://fapi.binance.com/fapi/v1/fundingRate?symbol=${upTarget}&limit=${LIMIT}`).then(r => r.json()),
                fetch(`https://api.bybit.com/v5/market/funding/history?category=linear&symbol=${upTarget}&limit=${LIMIT}`).then(r => r.json())
            ]);

            const bnRaw = Array.isArray(bnR) ? bnR : [];
            const bbRaw = bbR.result?.list || [];

            // Реальные данные — только фактические начисления с бирж
            const bnData = bnRaw.map(i => ({ ts: Math.floor(i.fundingTime / 1000), rate: parseFloat(i.fundingRate) * 100 }));
            const bbData = bbRaw.map(i => ({ ts: Math.floor(parseInt(i.fundingRateTimestamp) / 1000), rate: parseFloat(i.fundingRate) * 100 }));

            // Ключевое изменение: ТОЛЬКО точные совпадения (±5 минут)
            // Binance 4ч, Bybit 1ч — у каждой биржи свой список реальных начислений
            const TOLERANCE_S = 5 * 60; // 5 минут

            // Собираем все уникальные временные метки обеих бирж
            const allTs = [...new Set([
                ...bnData.map(d => d.ts),
                ...bbData.map(d => d.ts)
            ])].sort((a, b) => b - a);

            const merged = [];
            for (const ts of allTs) {
                // Ищем точное начисление на каждой бирже в пределах ±5 мин от этой метки
                const bnMatch = bnData.find(d => Math.abs(d.ts - ts) <= TOLERANCE_S);
                const bbMatch = bbData.find(d => Math.abs(d.ts - ts) <= TOLERANCE_S);

                // Пропускаем если ни одна биржа не начислила (не должно быть, но как защита)
                if (!bnMatch && !bbMatch) continue;

                // Спред считаем только если ОБЕ биржи начислили в этот период
                let spread = null;
                if (bnMatch && bbMatch) {
                    spread = currentDir === 'BN_LONG'
                        ? (bbMatch.rate - bnMatch.rate)
                        : (bnMatch.rate - bbMatch.rate);
                }

                merged.push({
                    ts: ts * 1000,
                    bn: bnMatch ? bnMatch.rate : null,   // null = не начислялось
                    bb: bbMatch ? bbMatch.rate : null,
                    spread
                });

                if (merged.length >= 100) break;
            }

            setHist(merged);
        } catch (e) {
            console.error('[FundingHistory] Error:', e);
        } finally {
            setLoading(false);
        }
    }, []);


    useEffect(() => { loadHist(sym, dir); }, [sym, dir, loadHist]);

    return (
        <div className="f-hist-modal" onClick={onClose}>
            <div className="f-hist-box" onClick={e => e.stopPropagation()}>
                <div className="f-hist-h">
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <Icon name="History" color="var(--orange)" size={18} />
                        <span style={{ fontWeight: 800, color: 'var(--orange)' }}>История</span>
                    </div>
                    <input
                        className="f-hist-search"
                        value={sym}
                        onChange={e => setSym(e.target.value)}
                        placeholder="Введите тикер (напр. BTC)..."
                        autoFocus
                    />
                    <button className="rbtn" onClick={() => onClose()}>
                        <Icon name="X" size={18} />
                    </button>
                </div>

                <div className="f-hist-dir-wrap">
                    <button
                        className={`f-hist-dir-btn ${dir === 'BN_LONG' ? 'active' : ''}`}
                        onClick={() => setDir('BN_LONG')}
                    >
                        BN Long / BB Short
                    </button>
                    <button
                        className={`f-hist-dir-btn ${dir === 'BB_LONG' ? 'active' : ''}`}
                        onClick={() => setDir('BB_LONG')}
                    >
                        BB Long / BN Short
                    </button>
                </div>

                <div className="f-hist-list">
                    <div className="f-h-row head">
                        <span>Время</span>
                        <span className="f-h-val">Binance</span>
                        <span className="f-h-val">Bybit</span>
                        <span className="f-h-spread">Спред</span>
                    </div>
                    {loading && <div style={{ padding: 20, textAlign: 'center', fontSize: 12, color: 'var(--dim)' }}>Загрузка истории...</div>}
                    {!loading && hist.map(i => (
                        <div className="f-h-row" key={i.ts}>
                            <span className="f-h-time">{new Date(i.ts).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</span>
                            <span className="f-h-val" style={{ color: i.bn !== null ? (i.bn >= 0 ? '#10c89b' : '#f7525f') : 'var(--dim)' }}>
                                {i.bn !== null ? (i.bn >= 0 ? '+' : '') + i.bn.toFixed(4) + '%' : '—'}
                            </span>
                            <span className="f-h-val" style={{ color: i.bb !== null ? (i.bb >= 0 ? '#10c89b' : '#f7525f') : 'var(--dim)' }}>
                                {i.bb !== null ? (i.bb >= 0 ? '+' : '') + i.bb.toFixed(4) + '%' : '—'}
                            </span>
                            <span className="f-h-spread" style={{ color: i.spread !== null ? (i.spread >= 0 ? '#10c89b' : '#f7525f') : 'var(--dim)', fontWeight: i.spread !== null ? 700 : 400 }}>
                                {i.spread !== null ? (i.spread >= 0 ? '+' : '') + i.spread.toFixed(3) + '%' : '—'}
                            </span>
                        </div>
                    ))}
                    {!loading && hist.length === 0 && <div style={{ padding: 20, textAlign: 'center', color: 'var(--dim)' }}>Данные не найдены</div>}
                </div>
            </div>
        </div>
    );
}

// ─── Card Component ────────────────────────────────────────────────────────────
export function Card({ item, onOpenTV, onToggleFav, onOpenHist }) {
    const [toast, setToast] = useState({ msg: '', show: false });

    const buyCfg = EXCHANGES[item.buyExc];
    const sellCfg = EXCHANGES[item.sellExc];

    const handleCopy = () => {
        navigator.clipboard.writeText(item.symbol);
        setToast({ msg: 'Скопировано!', show: true });
        setTimeout(() => setToast(prev => ({ ...prev, show: false })), 2000);
    };

    return (
        <div className={`card ${item.isFav ? 'fav' : ''}`}>
            <Toast {...toast} message={toast.msg} visible={toast.show} />
            <div className="card-head">
                <div style={{ flex: 1 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <div className="sym-name" onClick={handleCopy} title="Нажмите, чтобы скопировать">
                            {item.symbol.replace('USDT', '')} <span className="sym-sub">USDT</span>
                        </div>
                        <button className={`fav-btn ${item.isFav ? 'active' : ''}`} onClick={() => onToggleFav(item.symbol)}>
                            <Icon name="Star" size={14} fill={item.isFav ? 'var(--orange)' : 'none'} stroke={item.isFav ? 'var(--orange)' : 'currentColor'} />
                        </button>
                    </div>
                    <div className="dir-badge">
                        <span className="exc-tag" style={{ background: buyCfg.bg, color: buyCfg.color }}>🟢 {buyCfg.name}</span>
                        <Icon name="ArrowRight" size={12} color="var(--dim)" />
                        <span className="exc-tag" style={{ background: sellCfg.bg, color: sellCfg.color }}>🔴 {sellCfg.name}</span>
                    </div>
                    <div style={{ fontSize: 10, marginTop: 3, display: 'flex', gap: '5px' }}>
                        {item.bnChg !== 0 && (
                            <>
                                <span style={{ color: item.bnChg >= 0 ? 'var(--green)' : 'var(--red)' }}>BN 24h: {item.bnChg >= 0 ? '+' : ''}{item.bnChg?.toFixed(2)}%</span>
                                <span style={{ color: 'var(--muted)' }}>|</span>
                            </>
                        )}
                        <span style={{ color: item.bbChg >= 0 ? 'var(--green)' : 'var(--red)' }}>BB 24h: {item.bbChg >= 0 ? '+' : ''}{item.bbChg?.toFixed(2)}%</span>
                    </div>
                </div>
                <div>
                    <div className="spread-v" style={{ color: 'var(--green)' }}>{item.spread.toFixed(2)}%</div>
                    <div className="spread-l">Спред</div>
                </div>
            </div>
            <div className="fair-row">
                <span className="fair-lbl">Fair Price</span>
                <span className="fair-val">{fmtP(item.fairPrice)}</span>
            </div>
            <div className="price-grid">
                <div className="pi">
                    <div className="pi-lbl"><span style={{ color: 'var(--green)' }}>LONG</span> <span style={{ color: buyCfg.color }}>{buyCfg.name}</span></div>
                    <div className="pi-val">{fmtP(item.buyPrice)}</div>
                </div>
                <div className="pi">
                    <div className="pi-lbl"><span style={{ color: 'var(--red)' }}>SHORT</span> <span style={{ color: sellCfg.color }}>{sellCfg.name}</span></div>
                    <div className="pi-val">{fmtP(item.sellPrice)}</div>
                </div>
            </div>
            <DevBar devs={item.devs} />
            <div className="metrics">
                <div className="mx-mono">
                    <div className="mx-side bn">
                        <div className="mx-l" style={{ color: '#F0B90B' }}>Binance Фандинг</div>
                        <div className="mx-v" style={{ color: item.bnFund?.rate >= 0 ? '#10c89b' : '#f7525f' }}>
                            {item.bnFund?.rate >= 0 ? '+' : ''}{item.bnFund?.rate?.toFixed(4) || '0.0000'}%
                        </div>
                        <div className="mx-sub">Через: <Countdown nextTime={item.bnFund?.next} interval={item.bnFund?.interval} /></div>
                    </div>
                    <div className="mx-center">
                        <div className="mx-center-lbl">Выгода</div>
                        <div className="mx-center-val" style={{ color: item.fundingBenefit >= 0 ? '#10c89b' : '#f7525f' }}>
                            {item.fundingBenefit >= 0 ? '+' : ''}{item.fundingBenefit.toFixed(3)}%
                        </div>
                        <button className="hist-btn-mini" onClick={() => onOpenHist({ symbol: item.symbol, buyExc: item.buyExc })} title="История фандинга">
                            <Icon name="History" size={14} />
                        </button>
                    </div>
                    <div className="mx-side bb">
                        <div className="mx-l" style={{ color: '#FF9800' }}>Bybit Фандинг</div>
                        <div className="mx-v" style={{ color: item.bbFund?.rate >= 0 ? '#10c89b' : '#f7525f' }}>
                            {item.bbFund?.rate >= 0 ? '+' : ''}{item.bbFund?.rate?.toFixed(4) || '0.0000'}%
                        </div>
                        <div className="mx-sub">Через: <Countdown nextTime={item.bbFund?.next} interval={item.bbFund?.interval} /></div>
                    </div>
                </div>
            </div>
            <MiniChart symbol={item.symbol} />
            <div className="card-footer">
                <button className="flink" style={{ background: '#222', color: '#fff', border: '1px solid #444', flex: 1.2 }} onClick={() => onOpenTV(item.symbol)}>
                    <Icon name="BarChart3" size={14} className="mr-2" />
                    <span>Графики</span>
                </button>
                {Object.keys(item.devs).map(exc => {
                    const cfg = EXCHANGES[exc];
                    return (
                        <button key={exc} className="flink" style={{ background: cfg.bg, color: cfg.color, border: `1px solid ${cfg.color}33`, flex: 1 }} onClick={() => window.open(cfg.url(item.symbol), '_blank', 'noopener,noreferrer')}>
                            {cfg.name}
                        </button>
                    );
                })}
            </div>
        </div>
    );
}

// ─── ApiKeyModal ─────────────────────────────────────────────────────────────
export function ApiKeyModal({ existingKeys, onSave, onClose }) {
    const [bnKey, setBnKey] = useState(existingKeys?.bn?.key || '');
    const [bnSecret, setBnSecret] = useState(existingKeys?.bn?.secret || '');
    const [bbKey, setBbKey] = useState(existingKeys?.bb?.key || '');
    const [bbSecret, setBbSecret] = useState(existingKeys?.bb?.secret || '');

    const handleSave = () => {
        if (!bnKey || !bnSecret || !bbKey || !bbSecret) {
            alert('Заполните все 4 поля'); return;
        }
        onSave({ bn: { key: bnKey.trim(), secret: bnSecret.trim() }, bb: { key: bbKey.trim(), secret: bbSecret.trim() } });
    };

    const handleClear = () => {
        if (confirm('Удалить сохранённые API ключи?')) onSave(null);
    };

    return (
        <div className="api-key-overlay" onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
            <div className="api-key-modal">
                <h3>🔑 Подключить API</h3>
                <div className="api-key-sub">
                    Ключи хранятся только в вашем браузере. Рекомендуем создать <b>Read-Only</b> ключи с ограничением по IP.
                </div>

                <div className="api-exc-block">
                    <div className="api-exc-title" style={{ color: '#F0B90B' }}>⚡ Binance Futures</div>
                    <input className="api-key-input" type="text" placeholder="API Key" value={bnKey} onChange={e => setBnKey(e.target.value)} autoComplete="off" />
                    <input className="api-key-input" type="password" placeholder="Secret Key" value={bnSecret} onChange={e => setBnSecret(e.target.value)} autoComplete="new-password" />
                </div>

                <div className="api-exc-block">
                    <div className="api-exc-title" style={{ color: '#FF9800' }}>🟠 Bybit Linear</div>
                    <input className="api-key-input" type="text" placeholder="API Key" value={bbKey} onChange={e => setBbKey(e.target.value)} autoComplete="off" />
                    <input className="api-key-input" type="password" placeholder="Secret Key" value={bbSecret} onChange={e => setBbSecret(e.target.value)} autoComplete="new-password" />
                </div>

                <div className="api-modal-btns">
                    <button className="api-save-btn" onClick={handleSave}>✓ Сохранить</button>
                    {existingKeys && <button className="api-clear-btn" onClick={handleClear}>Удалить</button>}
                    <button className="api-cancel-btn" onClick={onClose}>Отмена</button>
                </div>
                <div className="api-security-note">
                    🔒 Ключи не покидают ваш браузер. Они нужны только для чтения позиций.
                </div>
            </div>
        </div>
    );
}

// ─── Portfolio View ───────────────────────────────────────────────────────────
export function PortfolioView({ allData, watchlist, setWatchlist, directions, setDirections, apiKeys, setApiKeys, jwt, user, onBack }) {
    const [portTab, setPortTab] = useState('positions');
    const [showKeyModal, setShowKeyModal] = useState(false);
    const [incomeLoading, setIncomeLoading] = useState(false);
    const [incomeData, setIncomeData] = useState({ bn: [], bb: [] });

    const [searchQ, setSearchQ] = useState('');
    const [suggestions, setSuggestions] = useState([]);

    const liveItems = useMemo(() => {
        if (!allData) return [];
        const all = computeSpreads(allData, 0, new Set(), undefined, '');
        return Array.from(watchlist).map(sym => {
            const item = all.find(i => i.symbol === sym + 'USDT' || i.symbol === sym);
            if (!item) return null;
            const symFull = sym.endsWith('USDT') ? sym : sym + 'USDT';
            const bnPrice = allData.bn?.prices?.get(symFull)?.price || null;
            const bbPrice = allData.bb?.data?.get(symFull)?.price || null;
            return { ...item, bnPrice, bbPrice };
        }).filter(Boolean);
    }, [allData, watchlist]);

    const avgSpread = liveItems.length > 0
        ? (liveItems.reduce((a, i) => a + i.fundingSpread, 0) / liveItems.length).toFixed(3) : '—';
    const bestItem = liveItems.length > 0
        ? liveItems.reduce((a, b) => b.fundingSpread > a.fundingSpread ? b : a) : null;

    const allSymbols = useMemo(() => {
        if (!allData) return [];
        return computeSpreads(allData, 0, new Set(), undefined, '').map(i => i.symbol.replace('USDT', ''));
    }, [allData]);

    const handleSearch = v => {
        setSearchQ(v);
        if (v.length < 2) { setSuggestions([]); return; }
        setSuggestions(allSymbols.filter(s => s.startsWith(v.toUpperCase()) && !watchlist.has(s)).slice(0, 8));
    };

    const addSymbol = sym => {
        const s = sym.toUpperCase().replace('USDT', '');
        if (!s || watchlist.has(s)) return;
        setWatchlist(prev => { const n = new Set(prev); n.add(s); return n; });
        setSearchQ(''); setSuggestions([]);
    };

    const removeSymbol = sym => setWatchlist(prev => { const n = new Set(prev); n.delete(sym); return n; });
    const toggleDirection = sym => setDirections(prev => ({
        ...prev, [sym]: prev[sym] === 'BN↑ / BB↓' ? 'BB↑ / BN↓' : 'BN↑ / BB↓',
    }));

    const [posLoading, setPosLoading] = useState(false);
    const [posError, setPosError] = useState(null);
    const [arbPairs, setArbPairs] = useState([]);
    const [pairFunding, setPairFunding] = useState({});
    const [lastUpdate, setLastUpdate] = useState(null);
    const [liveFundRates, setLiveFundRates] = useState({ bnF: new Map(), bbF: new Map() });

    // Обновляем live ставки фандинга каждые 3с (публичный API, без авторизации)
    useEffect(() => {
        if (portTab !== 'positions') return;
        const tick = async () => {
            try {
                const { bnF, bbF } = await fetchFundingOnly();
                setLiveFundRates({ bnF, bbF });
            } catch { }
        };
        tick();
        const iv = setInterval(tick, 3000); // 3 секунды — live ставки фандинга
        return () => clearInterval(iv);
    }, [portTab]);

    const loadPositions = useCallback(async () => {
        if (!apiKeys) return;
        setPosLoading(true); setPosError(null);
        try {
            const [bnPos, bbPos] = await Promise.all([
                fetchBnPositions(apiKeys.bn.key, apiKeys.bn.secret),
                fetchBbPositions(apiKeys.bb.key, apiKeys.bb.secret),
            ]);
            const pairs = matchArbPairs(bnPos, bbPos);
            setArbPairs(pairs);
            setLastUpdate(new Date());

            const fundingResults = await Promise.allSettled(
                pairs.map(async p => {
                    const [bnF, bbF] = await Promise.all([
                        fetchBnFunding(apiKeys.bn.key, apiKeys.bn.secret, p.symbol, p.openTime),
                        fetchBbFunding(apiKeys.bb.key, apiKeys.bb.secret, p.symbol, p.openTime),
                    ]);
                    return { symbol: p.symbol, bn: bnF, bb: bbF };
                })
            );
            const fundMap = {};
            fundingResults.forEach(r => {
                if (r.status === 'fulfilled') fundMap[r.value.symbol] = { bn: r.value.bn, bb: r.value.bb };
            });
            setPairFunding(fundMap);
        } catch (e) {
            setPosError('ОТкрытых позиций не найдено');
        } finally {
            setPosLoading(false);
        }
    }, [apiKeys]);

    const loadReports = useCallback(async () => {
        if (!apiKeys) return;
        setIncomeLoading(true);
        try {
            const [bnInc, bbInc] = await Promise.all([
                fetchDetailedIncomeBn(apiKeys.bn.key, apiKeys.bn.secret, 30),
                fetchDetailedIncomeBb(apiKeys.bb.key, apiKeys.bb.secret, 30),
            ]);
            setIncomeData({ bn: bnInc, bb: bbInc });
        } catch (e) {
            console.error('[Portfolio] Reports error:', e);
        } finally {
            setIncomeLoading(false);
        }
    }, [apiKeys]);

    // Загружаем позиции БЫСТРО отдельно (PNL), фандинг — реже в фоне
    const loadPnlOnly = useCallback(async () => {
        if (!apiKeys) return;
        try {
            const [bnPos, bbPos] = await Promise.all([
                fetchBnPositions(apiKeys.bn.key, apiKeys.bn.secret),
                fetchBbPositions(apiKeys.bb.key, apiKeys.bb.secret),
            ]);
            setArbPairs(matchArbPairs(bnPos, bbPos));
            setLastUpdate(new Date());
        } catch (e) {
            setPosError('Ошибка загрузки позиций');
        }
    }, [apiKeys]);

    const loadFundingOnly = useCallback(async (pairs) => {
        if (!apiKeys || pairs.length === 0) return;
        try {
            const results = await Promise.allSettled(
                pairs.map(async p => {
                    const [bnF, bbF] = await Promise.all([
                        fetchBnFunding(apiKeys.bn.key, apiKeys.bn.secret, p.symbol, p.openTime),
                        fetchBbFunding(apiKeys.bb.key, apiKeys.bb.secret, p.symbol, p.openTime),
                    ]);
                    return { symbol: p.symbol, bn: bnF, bb: bbF };
                })
            );
            const fundMap = {};
            results.forEach(r => {
                if (r.status === 'fulfilled') fundMap[r.value.symbol] = { bn: r.value.bn, bb: r.value.bb };
            });
            setPairFunding(fundMap);
        } catch (e) { /* тихая ошибка фандинга */ }
    }, [apiKeys]);

    // Авто-обновление позиций (PNL) каждые 3 секунды
    useEffect(() => {
        if (portTab !== 'positions' || !apiKeys) return;
        setPosLoading(true); setPosError(null);
        loadPnlOnly().finally(() => setPosLoading(false));
        const iv = setInterval(() => loadPnlOnly(), REFRESH * 1000);
        return () => clearInterval(iv);
    }, [portTab, apiKeys, loadPnlOnly]);

    // Авто-обновление фандинга каждые 10 секунд (в фоне, не блокируем PNL)
    useEffect(() => {
        if (portTab !== 'positions' || !apiKeys) return;
        loadFundingOnly(arbPairs);
        const iv = setInterval(() => loadFundingOnly(arbPairs), FUNDING_REFRESH * 1000);
        return () => clearInterval(iv);
    }, [portTab, apiKeys, arbPairs.length]); // eslint-disable-line

    useEffect(() => {
        if (portTab === 'reports' && apiKeys) loadReports();
    }, [portTab, apiKeys]);


    const totalPnl = arbPairs.reduce((s, p) => s + p.totalPnl, 0);
    const totalFunding = arbPairs.reduce((s, p) => {
        const f = pairFunding[p.symbol];
        return s + (f ? f.bn + f.bb : 0);
    }, 0);
    const totalWithFunding = totalPnl + totalFunding;

    const handleSaveKeys = async keys => {
        setApiKeys(keys);
        localStorage.setItem('rb_api_keys', keys ? JSON.stringify(keys) : 'null');
        setShowKeyModal(false);
        if (keys) { setArbPairs([]); setPairFunding({}); }

        if (jwt) {
            try {
                await authApi.saveKeys(jwt, keys);
                console.log('[Portfolio] Keys synced to server');
            } catch (e) {
                console.error('[Portfolio] Server sync failed', e);
            }
        }
    };

    return (
        <div className="port-cont">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
                <h2 style={{ margin: 0, fontWeight: 800, color: 'var(--orange)' }}>
                    <Icon name="Briefcase" size={20} style={{ marginRight: 8 }} /> Торговля
                </h2>
                <button
                    style={{
                        background: apiKeys ? 'rgba(16,200,155,0.1)' : user?.has_api_keys ? 'rgba(255,152,0,0.1)' : 'var(--s2)',
                        border: '1px solid ' + (apiKeys ? 'var(--green)' : user?.has_api_keys ? 'var(--orange)' : 'var(--border)'),
                        borderRadius: 8, padding: '6px 12px',
                        color: apiKeys ? 'var(--green)' : user?.has_api_keys ? 'var(--orange)' : 'var(--dim)',
                        fontSize: 11, fontWeight: 700, cursor: 'pointer'
                    }}
                    onClick={() => setShowKeyModal(true)}
                >
                    <Icon name={apiKeys ? 'Plug' : user?.has_api_keys ? 'KeyRound' : 'Plus'} size={12} style={{ marginRight: 4 }} />
                    {apiKeys ? 'API подключён' : user?.has_api_keys ? '🔑 Мои API ключи' : 'Подключить API'}
                </button>
            </div>

            <div className="port-tabs">
                <button className={`port-tab-btn ${portTab === 'positions' ? 'active' : ''}`} onClick={() => setPortTab('positions')}>
                    📊 Мои позиции
                </button>
                <button className={`port-tab-btn ${portTab === 'reports' ? 'active' : ''}`} onClick={() => setPortTab('reports')}>
                    📈 Отчеты
                </button>
            </div>

            {portTab === 'positions' && (
                <div>
                    {!apiKeys ? (
                        <div className="api-connect-banner">
                            <div className="api-banner-icon">🔌</div>
                            <div className="api-banner-title">Подключите API биржей</div>
                            <div className="api-banner-sub">
                                Введите Read-Only ключи Binance и Bybit. Система автоматически найдёт ваши арбитражные позиции и посчитает фандинг.
                            </div>
                            <button className="api-connect-btn" onClick={() => setShowKeyModal(true)}>
                                🔑 Подключить API
                            </button>
                        </div>
                    ) : (
                        <>
                            <div className="api-status-row">
                                <div className="api-status-dot" style={{ background: posError ? 'var(--red)' : posLoading ? 'var(--orange)' : 'var(--green)' }} />
                                <span>{posLoading ? 'Загрузка позиций...' : posError ? posError : lastUpdate ? `Обновлено: ${lastUpdate.toLocaleTimeString('ru-RU')}` : 'Нажмите обновить'}</span>
                                <button onClick={loadPositions} disabled={posLoading} style={{ marginLeft: 'auto', background: 'none', border: '1px solid var(--border)', borderRadius: 6, padding: '3px 8px', color: 'var(--dim)', fontSize: 11, cursor: 'pointer' }}>
                                    ↻ Обновить
                                </button>
                            </div>

                            {!posLoading && arbPairs.length > 0 && (
                                <div className="port-summary-row" style={{ marginBottom: 16 }}>
                                    <div className="port-stat">
                                        <div className="port-stat-lbl">Арб. пар</div>
                                        <div className="port-stat-val" style={{ color: 'var(--orange)' }}>{arbPairs.length}</div>
                                    </div>
                                    <div className="port-stat">
                                        <div className="port-stat-lbl">Итого PnL</div>
                                        <div className="port-stat-val" style={{ color: totalPnl >= 0 ? 'var(--green)' : 'var(--red)' }}>
                                            {totalPnl >= 0 ? '+' : ''}{totalPnl.toFixed(2)} $
                                        </div>
                                    </div>
                                    <div className="port-stat">
                                        <div className="port-stat-lbl">С фандингом</div>
                                        <div className="port-stat-val" style={{ color: totalWithFunding >= 0 ? 'var(--green)' : 'var(--red)' }}>
                                            {totalWithFunding >= 0 ? '+' : ''}{totalWithFunding.toFixed(2)} $
                                        </div>
                                    </div>
                                </div>
                            )}

                            <div className="port-grid">
                                {posLoading && (
                                    <div className="api-loading-card">
                                        <div className="spinner" style={{ width: 28, height: 28, margin: '0 auto 12px' }} />
                                        Загружаем позиции с бирж...
                                    </div>
                                )}
                                {!posLoading && !posError && arbPairs.length === 0 && (
                                    <div className="api-empty" style={{ gridColumn: '1/-1' }}>
                                        <Icon name="PackageOpen" size={36} color="var(--border)" />
                                        <p style={{ marginTop: 12, color: 'var(--dim)' }}>ОТкрытых позиций не найдено.<br />Нужны открытые позиции на обеих биржах в противоположных направлениях.</p>
                                    </div>
                                )}
                                {!posLoading && arbPairs.map(p => {
                                    const f = pairFunding[p.symbol];
                                    const totalF = f ? f.bn + f.bb : null;
                                    const liveSpread = (() => {
                                        if (!allData) return null;
                                        const all = computeSpreads(allData, 0, new Set());
                                        const it = all.find(i => i.symbol === p.symbol);
                                        return it ? it.spread : null;
                                    })();
                                    return (
                                        <div key={p.symbol} className="pos-card">
                                            <div className="pos-card-head">
                                                <div>
                                                    <div className="pos-sym">{p.symbol.replace('USDT', '')} <span style={{ fontSize: 11, color: 'var(--dim)', fontWeight: 400 }}>USDT</span></div>
                                                    <div className="pos-dir-badge" style={{ marginTop: 4 }}>
                                                        BN {p.bnSide} / BB {p.bbSide}
                                                    </div>
                                                    {p.openTime && (
                                                        <div style={{ fontSize: 9, color: 'var(--dim)', marginTop: 3 }}>
                                                            📅 {new Date(p.openTime).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' })}
                                                        </div>
                                                    )}
                                                </div>
                                                <div className="pos-pnl">
                                                    {(() => {
                                                        const fundTotal = pairFunding[p.symbol];
                                                        const fVal = fundTotal ? fundTotal.bn + fundTotal.bb : null;
                                                        const totalWithF = fVal !== null ? p.totalPnl + fVal : null;
                                                        return (
                                                            <>
                                                                <div className="pos-pnl-val" style={{ color: p.totalPnl >= 0 ? 'var(--green)' : 'var(--red)' }}>
                                                                    {p.totalPnl >= 0 ? '+' : ''}{p.totalPnl.toFixed(2)} $
                                                                </div>
                                                                <div className="pos-pnl-lbl">Unrealized PnL</div>
                                                                {totalWithF !== null && (
                                                                    <div style={{ marginTop: 4, fontSize: 11, color: totalWithF >= 0 ? 'var(--green)' : 'var(--red)', fontWeight: 700 }}>
                                                                        {totalWithF >= 0 ? '+' : ''}{totalWithF.toFixed(2)} $ <span style={{ fontSize: 9, fontWeight: 400, opacity: 0.7 }}>с фандингом</span>
                                                                    </div>
                                                                )}
                                                            </>
                                                        );
                                                    })()}
                                                </div>
                                            </div>

                                            <div className="pos-grid">
                                                <div className="pos-cell">
                                                    <div className="pos-cell-lbl" style={{ color: '#F0B90B' }}>BN Вход</div>
                                                    <div className="pos-cell-val">{p.bnEntry.toFixed(4)}</div>
                                                </div>
                                                <div className="pos-cell">
                                                    <div className="pos-cell-lbl" style={{ color: '#FF9800' }}>BB Вход</div>
                                                    <div className="pos-cell-val">{p.bbEntry.toFixed(4)}</div>
                                                </div>
                                                <div className="pos-cell">
                                                    <div className="pos-cell-lbl" style={{ color: '#F0B90B' }}>BN Объём</div>
                                                    <div className="pos-cell-val">{p.bnSize.toFixed(4)}</div>
                                                    <div style={{ fontSize: 9, color: 'var(--dim)', marginTop: 1 }}>≈ {(p.bnUsdt || p.bnSize * p.bnEntry).toFixed(1)} USDT</div>
                                                </div>
                                                <div className="pos-cell">
                                                    <div className="pos-cell-lbl" style={{ color: '#FF9800' }}>BB Объём</div>
                                                    <div className="pos-cell-val">{p.bbSize.toFixed(4)}</div>
                                                    <div style={{ fontSize: 9, color: 'var(--dim)', marginTop: 1 }}>≈ {(p.bbUsdt || p.bbSize * p.bbEntry).toFixed(1)} USDT</div>
                                                </div>
                                            </div>

                                            <div className="pos-footer">
                                                <div>
                                                    <div style={{ color: 'var(--dim)', fontSize: 9, textTransform: 'uppercase', marginBottom: 2 }}>Фандинг по позиции</div>
                                                    {totalF !== null ? (
                                                        <span className={totalF >= 0 ? 'pos-funding-earned' : 'pos-funding-paid'}>
                                                            {totalF >= 0 ? '▲ +' : '▼ '}{totalF.toFixed(2)} $
                                                        </span>
                                                    ) : <span style={{ color: 'var(--dim)' }}>загрузка...</span>}
                                                </div>
                                                {(() => {
                                                    const bnLive = liveFundRates.bnF.get(p.symbol);
                                                    const bbLive = liveFundRates.bbF.get(p.symbol);
                                                    if (!bnLive && !bbLive) return null;
                                                    // Спред: лонг на бирже с меньшим фандингом, шорт — с большим
                                                    const bnRate = bnLive?.rate ?? 0;
                                                    const bbRate = bbLive?.rate ?? 0;
                                                    const spread = p.bnSide === 'Long'
                                                        ? (bbRate - bnRate)  // BN Long: платим BN, получаем BB
                                                        : (bnRate - bbRate); // BB Long
                                                    return (
                                                        <div style={{ textAlign: 'right' }}>
                                                            <div style={{ color: 'var(--dim)', fontSize: 9, textTransform: 'uppercase', marginBottom: 2 }}>Live фанд. спред</div>
                                                            <span style={{ color: spread >= 0 ? 'var(--green)' : 'var(--red)', fontWeight: 700 }}>
                                                                {spread >= 0 ? '+' : ''}{spread.toFixed(4)}%
                                                            </span>
                                                            <div style={{ fontSize: 8, color: 'var(--dim)', marginTop: 1 }}>
                                                                <span style={{ color: '#F0B90B' }}>BN {bnRate >= 0 ? '+' : ''}{bnRate.toFixed(4)}%</span>
                                                                {' / '}
                                                                <span style={{ color: '#FF9800' }}>BB {bbRate >= 0 ? '+' : ''}{bbRate.toFixed(4)}%</span>
                                                            </div>
                                                        </div>
                                                    );
                                                })()}
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        </>
                    )}
                </div>
            )}

            {portTab === 'reports' && (
                <div className="reports-cont">
                    {!apiKeys ? (
                        <div className="api-connect-banner">
                            <div className="api-banner-icon">📈</div>
                            <div className="api-banner-title">Отчеты по прибыли</div>
                            <div className="api-banner-sub">Для построения отчетов необходимо подключить API Binance и Bybit.</div>
                            <button className="api-connect-btn" onClick={() => setShowKeyModal(true)}>🔑 Подключить API</button>
                        </div>
                    ) : (
                        <>
                            {incomeLoading ? (
                                <div className="api-loading-card">
                                    <div className="spinner" style={{ width: 28, height: 28, margin: '0 auto 12px' }} />
                                    Формируем отчет за 30 дней...
                                </div>
                            ) : (() => {
                                // ── Группируем по тикеру ────────────────────────────
                                const bySymbol = {};

                                incomeData.bn.forEach(r => {
                                    const sym = r.symbol || 'OTHER';
                                    if (!bySymbol[sym]) bySymbol[sym] = { pnl: 0, funding: 0, commission: 0 };
                                    const v = parseFloat(r.income || 0);
                                    if (r.incomeType === 'REALIZED_PNL') bySymbol[sym].pnl += v;
                                    else if (r.incomeType === 'FUNDING_FEE') bySymbol[sym].funding += v;
                                    else if (r.incomeType === 'COMMISSION') bySymbol[sym].commission += v;
                                });

                                incomeData.bb.forEach(r => {
                                    const sym = (r.symbol || 'OTHER').replace('USDT', '');
                                    const symFull = sym + 'USDT';
                                    if (!bySymbol[symFull]) bySymbol[symFull] = { pnl: 0, funding: 0, commission: 0 };
                                    const v = parseFloat(r.amount || 0);

                                    if (r.type === 'REALIZED_PNL_BB') bySymbol[symFull].pnl += v;
                                    else if (r.type === 'FUNDING' || r.type === 'SETTLEMENT') bySymbol[symFull].funding += v;
                                    else if (r.type === 'TRADE' || r.type === 'FEE' || r.type === 'COMMISSION') bySymbol[symFull].commission += v;
                                });

                                const symbols = Object.entries(bySymbol)
                                    .map(([sym, d]) => ({
                                        sym,
                                        ...d,
                                        net: d.pnl + d.funding + d.commission
                                    }))
                                    .filter(s => Math.abs(s.net) > 0.0001 || Math.abs(s.pnl) > 0.0001)
                                    .sort((a, b) => Math.abs(b.net) - Math.abs(a.net));

                                // ── Итоги ───────────────────────────────────────────
                                const totPnl = symbols.reduce((s, x) => s + x.pnl, 0);
                                const totFund = symbols.reduce((s, x) => s + x.funding, 0);
                                const totComm = symbols.reduce((s, x) => s + x.commission, 0);
                                const totNet = totPnl + totFund + totComm;

                                return (
                                    <>
                                        {/* ── Summary ── */}
                                        <div className="port-summary-row" style={{ marginBottom: 20 }}>
                                            <div className="port-stat">
                                                <div className="port-stat-lbl">Чистая (30д)</div>
                                                <div className="port-stat-val" style={{ color: totNet >= 0 ? 'var(--green)' : 'var(--red)' }}>
                                                    {totNet >= 0 ? '+' : ''}{totNet.toFixed(2)} $
                                                </div>
                                            </div>
                                            <div className="port-stat">
                                                <div className="port-stat-lbl">Фандинг</div>
                                                <div className="port-stat-val" style={{ color: totFund >= 0 ? 'var(--green)' : 'var(--red)' }}>
                                                    {totFund >= 0 ? '+' : ''}{totFund.toFixed(2)} $
                                                </div>
                                            </div>
                                            <div className="port-stat">
                                                <div className="port-stat-lbl">Комиссии</div>
                                                <div className="port-stat-val" style={{ color: totComm >= 0 ? 'var(--green)' : 'var(--red)' }}>
                                                    {totComm.toFixed(2)} $
                                                </div>
                                            </div>
                                        </div>

                                        {/* ── Карточки по тикерам ── */}
                                        {symbols.length === 0 && (
                                            <div className="api-empty">
                                                <Icon name="PackageOpen" size={32} color="var(--border)" />
                                                <p style={{ marginTop: 12, color: 'var(--dim)' }}>Нет закрытых сделок за 30 дней</p>
                                            </div>
                                        )}
                                        <div className="port-grid">
                                            {symbols.map(s => (
                                                <div key={s.sym} className="pos-card">
                                                    {/* Заголовок */}
                                                    <div className="pos-card-head">
                                                        <div>
                                                            <div className="pos-sym">
                                                                {s.sym.replace('USDT', '')} <span style={{ fontSize: 11, color: 'var(--dim)', fontWeight: 400 }}>USDT</span>
                                                            </div>
                                                            <div style={{ fontSize: 9, color: 'var(--dim)', marginTop: 3 }}>30 дней</div>
                                                        </div>
                                                        <div className="pos-pnl">
                                                            <div className="pos-pnl-val" style={{ color: s.net >= 0 ? 'var(--green)' : 'var(--red)' }}>
                                                                {s.net >= 0 ? '+' : ''}{s.net.toFixed(2)} $
                                                            </div>
                                                            <div className="pos-pnl-lbl">Итого</div>
                                                        </div>
                                                    </div>

                                                    {/* Ячейки */}
                                                    <div className="pos-grid" style={{ marginTop: 10 }}>
                                                        <div className="pos-cell">
                                                            <div className="pos-cell-lbl">📊 Реализ. PNL</div>
                                                            <div className="pos-cell-val" style={{ color: s.pnl >= 0 ? 'var(--green)' : 'var(--red)', fontSize: 13 }}>
                                                                {s.pnl >= 0 ? '+' : ''}{s.pnl.toFixed(4)} $
                                                            </div>
                                                        </div>
                                                        <div className="pos-cell">
                                                            <div className="pos-cell-lbl">💰 Фандинг</div>
                                                            <div className="pos-cell-val" style={{ color: s.funding >= 0 ? 'var(--green)' : 'var(--red)', fontSize: 13 }}>
                                                                {s.funding >= 0 ? '+' : ''}{s.funding.toFixed(4)} $
                                                            </div>
                                                        </div>
                                                        {s.commission !== 0 && (
                                                            <div className="pos-cell" style={{ gridColumn: '1 / -1' }}>
                                                                <div className="pos-cell-lbl">🏦 Комиссии</div>
                                                                <div className="pos-cell-val" style={{ color: 'var(--red)', fontSize: 13 }}>
                                                                    {s.commission.toFixed(4)} $
                                                                </div>
                                                            </div>
                                                        )}
                                                    </div>
                                                </div>
                                            ))}
                                        </div>
                                    </>
                                );
                            })()}
                        </>
                    )}
                </div>
            )}

            {/* Watchlist section was here - removed per user request */}

            <button className="back-to-scanner" onClick={onBack}>
                <Icon name="ArrowLeft" size={16} />
                Вернуться к сканеру
            </button>

            {showKeyModal && <ApiKeyModal existingKeys={apiKeys} onSave={handleSaveKeys} onClose={() => setShowKeyModal(false)} />}
        </div>
    );
}
