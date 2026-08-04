import React, { Suspense, lazy, useEffect, useState } from 'react';
import {
  BadgeDollarSign,
  BarChart3,
  BookOpenCheck,
  BriefcaseBusiness,
  ChartNoAxesCombined,
  Database,
  FlaskConical,
  Menu,
  PanelLeftClose,
  Radar,
  SlidersHorizontal,
  X,
} from 'lucide-react';
const DailyMonitor = lazy(() => import('./components/DailyMonitor.jsx'));
const TradeDecision = lazy(() => import('./components/TradeDecision.jsx'));
const MarketScreener = lazy(() => import('./components/MarketScreener.jsx'));
const FundAnalysis = lazy(() => import('./components/FundAnalysis.jsx'));
const Backtest = lazy(() => import('./components/Backtest.jsx'));
const CrawlerData = lazy(() => import('./components/CrawlerData.jsx'));
const Portfolio = lazy(() => import('./components/Portfolio.jsx'));
import { useLocalStorage } from './hooks/useLocalStorage.js';
import { usePortfolioSync } from './hooks/usePortfolioSync.js';
import { fetchDuePortfolioReminders } from './lib/apiClient.js';

const NAV_ITEMS = [
  { id: 'monitor', label: '首页', icon: Radar, subtitle: '每日监控与买卖决策', views: ['monitor', 'decision'] },
  { id: 'market', label: '发现', icon: SlidersHorizontal, subtitle: '市场筛选与基金研究', views: ['market', 'analysis'] },
  { id: 'portfolio', label: '组合', icon: BriefcaseBusiness, subtitle: '持仓、风险与再平衡', views: ['portfolio'] },
  { id: 'backtest', label: '复盘', icon: FlaskConical, subtitle: '回测、预测账本与验证', views: ['backtest'] },
  { id: 'crawler', label: '数据', icon: Database, subtitle: '来源、采集与披露状态', views: ['crawler'] },
];

const VIEW_META = {
  monitor: { title: '每日监控', description: '权威政策 · 跨市场联动 · 持仓复核' },
  market: { title: '市场筛选', description: '风险收益评分 · 多周期方向概率' },
  analysis: { title: '基金分析', description: '净值趋势 · 技术指标 · 研究信号' },
  decision: { title: '买卖决策', description: '批量代码 · 资金约束 · 实际操作' },
  backtest: { title: '策略回测', description: '无前视偏差 · 现金流与费用建模' },
  crawler: { title: '数据采集', description: 'FundCrawler · 结果与候选池' },
  portfolio: { title: '模拟持仓', description: '本地自选 · 持仓盈亏估算' },
};

function Sidebar({ activeView, onNavigate, collapsed, onToggle }) {
  return (
    <aside className={`app-sidebar ${collapsed ? 'sidebar-collapsed' : ''}`}>
      <div className="brand-lockup">
        <span className="brand-mark"><BarChart3 size={21} /></span>
        <div><strong>净值研究室</strong><small>NAV RESEARCH - NEXT / 4312</small></div>
      </div>

      <nav className="primary-nav" aria-label="主导航">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          return (
            <button
              className={item.views.includes(activeView) ? 'active' : ''}
              type="button"
              key={item.id}
              onClick={() => onNavigate(item.id)}
              title={collapsed ? item.label : undefined}
            >
              <Icon size={19} />
              <span>{item.label}</span>
              {item.views.includes(activeView) ? <i /> : null}
            </button>
          );
        })}
      </nav>

      <div className="sidebar-foot">
        <div className="research-mode"><BookOpenCheck size={16} /><span>研究模式</span><i /></div>
        <button type="button" onClick={onToggle} aria-label={collapsed ? '展开侧栏' : '收起侧栏'} title={collapsed ? '展开侧栏' : '收起侧栏'}>
          <PanelLeftClose size={17} />
          <span>收起侧栏</span>
        </button>
      </div>
    </aside>
  );
}

function MobileNavigation({ activeView, onNavigate }) {
  return (
    <nav className="mobile-bottom-nav" aria-label="移动端导航">
      {NAV_ITEMS.map((item) => {
        const Icon = item.icon;
        return (
          <button className={item.views.includes(activeView) ? 'active' : ''} type="button" key={item.id} onClick={() => onNavigate(item.id)}>
            <Icon size={19} /><span>{item.label}</span>
          </button>
        );
      })}
    </nav>
  );
}

export default function App() {
  const [activeView, setActiveView] = useState(() => {
    if (typeof window === 'undefined') return 'monitor';
    const requested = window.location.hash.replace(/^#/, '');
    return Object.prototype.hasOwnProperty.call(VIEW_META, requested) ? requested : 'monitor';
  });
  const [selectedFund, setSelectedFund] = useState(null);
  const { holdings, setHoldings, watchlist, setWatchlist } = usePortfolioSync();
  const [sidebarCollapsed, setSidebarCollapsed] = useLocalStorage('nav-research-sidebar-v1', false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  useEffect(() => {
    function syncHashView() {
      const requested = window.location.hash.replace(/^#/, '');
      if (Object.prototype.hasOwnProperty.call(VIEW_META, requested)) setActiveView(requested);
    }
    window.addEventListener('hashchange', syncHashView);
    return () => window.removeEventListener('hashchange', syncHashView);
  }, []);

  useEffect(() => {
    const notified = new Set();
    let stopped = false;
    async function checkReminders() {
      try {
        const payload = await fetchDuePortfolioReminders();
        const due = Array.isArray(payload?.reminders) ? payload.reminders : [];
        if (stopped || typeof window === 'undefined' || !('Notification' in window) || Notification.permission !== 'granted') return;
        due.forEach((item) => {
          const id = String(item.id || `${item.code}-${item.date}`);
          if (notified.has(id)) return;
          notified.add(id);
          new Notification(`基金复核提醒：${item.name || item.code || '组合计划'}`, { body: `计划日期 ${item.date || '--'}，请重新核对数据和申赎规则。` });
        });
      } catch {
        // Reminder checks are best effort and must not block the research UI.
      }
    }
    checkReminders();
    const timer = window.setInterval(checkReminders, 5 * 60_000);
    return () => { stopped = true; window.clearInterval(timer); };
  }, []);


  const meta = VIEW_META[activeView];
  const activeGroup = NAV_ITEMS.find((item) => item.views.includes(activeView)) || NAV_ITEMS[0];

  function navigate(view) {
    const nextView = Object.prototype.hasOwnProperty.call(VIEW_META, view) ? view : 'monitor';
    setActiveView(nextView);
    if (window.location.hash !== '#' + nextView) window.history.replaceState(null, '', '#' + nextView);
    setMobileMenuOpen(false);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function analyzeFund(fund) {
    if (!fund?.code) return;
    setSelectedFund({
      code: String(fund.code),
      name: fund.name || String(fund.code),
      type: fund.type || '',
      ...fund,
    });
    navigate('analysis');
  }

  function toggleWatch(fund) {
    if (!fund?.code) return;
    const code = String(fund.code);
    setWatchlist((current) => {
      const list = Array.isArray(current) ? current : [];
      if (list.some((item) => String(item.code) === code)) return list.filter((item) => String(item.code) !== code);
      return [...list, {
        code,
        name: fund.name || code,
        type: fund.type || '',
        latestNav: fund.latestNav,
        navDate: fund.navDate,
        score: fund.score,
        riskLevel: fund.riskLevel,
        signal: fund.signal,
        addedAt: new Date().toISOString(),
      }];
    });
  }

  function applyPlanToPortfolio(plan, fund) {
    if (!plan || !fund?.code) return;
    const code = String(fund.code);
    const latestNav = Number(fund.latestNav ?? fund.latestAnalysisNav ?? 0);
    setHoldings((current) => {
      const list = Array.isArray(current) ? current : [];
      const existing = list.find((item) => String(item.code) === code);
      const record = {
        id: existing?.id || `${code}-planned`,
        code,
        name: fund.name || code,
        type: fund.type || '基金',
        shares: existing?.shares || 0,
        cost: existing?.cost || latestNav,
        latestNav: latestNav || existing?.latestNav || 0,
        navDate: fund.navDate || existing?.navDate || null,
        targetWeight: plan.targetWeight,
        plan,
        updatedAt: new Date().toISOString(),
      };
      return existing ? list.map((item) => item.id === existing.id ? { ...item, ...record } : item) : [...list, record];
    });
    navigate('portfolio');
  }
  return (
    <div className={`app-shell ${sidebarCollapsed ? 'shell-collapsed' : ''}`}>
      <Sidebar
        activeView={activeView}
        onNavigate={navigate}
        collapsed={sidebarCollapsed}
        onToggle={() => setSidebarCollapsed((value) => !value)}
      />

      <div className="mobile-topbar">
        <div className="brand-lockup"><span className="brand-mark"><BarChart3 size={19} /></span><div><strong>净值研究室</strong></div></div>
        <button className="icon-button" type="button" onClick={() => setMobileMenuOpen((value) => !value)} aria-label={mobileMenuOpen ? '关闭导航' : '打开导航'}>
          {mobileMenuOpen ? <X size={19} /> : <Menu size={19} />}
        </button>
        {mobileMenuOpen ? (
          <div className="mobile-menu-popover">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              return <button type="button" className={item.views.includes(activeView) ? 'active' : ''} key={item.id} onClick={() => navigate(item.id)}><Icon size={18} /><span><strong>{item.label}</strong><small>{item.subtitle}</small></span></button>;
            })}
          </div>
        ) : null}
      </div>

      <main className="app-main">
        <header className="page-header">
          <div>
            <h1>{meta.title}</h1>
            <p>{meta.description}</p>
          </div>
          <div className="service-status"><span><i />数据服务在线</span><b>{new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', weekday: 'short' }).format(new Date())}</b></div>
        </header>

        <nav className="context-subnav" aria-label="当前模块视图">
          {activeGroup.views.map((viewId) => {
            const view = VIEW_META[viewId];
            return <button type="button" key={viewId} className={activeView === viewId ? 'active' : ''} onClick={() => navigate(viewId)} aria-pressed={activeView === viewId}>{view.title}</button>;
          })}
        </nav>

        <div className="page-content">
          <Suspense fallback={<div className="data-panel"><div className="state-panel" role="status">正在载入</div></div>}>
            {activeView === 'monitor' ? <DailyMonitor holdings={holdings} /> : null}
            {activeView === 'market' ? <MarketScreener watchlist={watchlist} onToggleWatch={toggleWatch} onAnalyze={analyzeFund} /> : null}
            {activeView === 'analysis' ? <FundAnalysis selectedFund={selectedFund} watchlist={watchlist} onToggleWatch={toggleWatch} onApplyPlan={applyPlanToPortfolio} /> : null}
            {activeView === 'decision' ? <TradeDecision holdings={holdings} onAnalyze={analyzeFund} /> : null}
            {activeView === 'backtest' ? <Backtest selectedFund={selectedFund} /> : null}
            {activeView === 'crawler' ? <CrawlerData /> : null}
            {activeView === 'portfolio' ? <Portfolio holdings={holdings} setHoldings={setHoldings} watchlist={watchlist} onToggleWatch={toggleWatch} onAnalyze={analyzeFund} /> : null}
          </Suspense>
        </div>
      </main>

      <MobileNavigation activeView={activeView} onNavigate={navigate} />
    </div>
  );
}

