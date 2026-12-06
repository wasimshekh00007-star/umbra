import { useEffect, useRef, useState } from 'react';
import { createChart, CandlestickSeries, HistogramSeries, LineStyle } from 'lightweight-charts';
import { klines } from './market.js';

const INTERVALS = ['1m', '5m', '15m', '1h', '4h', '1d'];

export default function Chart({ symbol, decimals, mark, lines }) {
  const el = useRef(null);
  const chartRef = useRef(null);
  const seriesRef = useRef(null);
  const volRef = useRef(null);
  const plRef = useRef([]);
  const [interval, setIntervalV] = useState('15m');
  const [source, setSource] = useState('');
  const [err, setErr] = useState('');

  useEffect(() => {
    const chart = createChart(el.current, {
      autoSize: true,
      layout: { background: { color: 'transparent' }, textColor: '#8b86a3', fontFamily: 'JetBrains Mono, ui-monospace, monospace', fontSize: 11, attributionLogo: false },
      grid: { vertLines: { color: 'rgba(139,92,246,0.06)' }, horzLines: { color: 'rgba(139,92,246,0.06)' } },
      rightPriceScale: { borderColor: '#1d1930' },
      timeScale: { borderColor: '#1d1930', timeVisible: true, secondsVisible: false },
      crosshair: { vertLine: { color: '#6d5bd0', labelBackgroundColor: '#3b2f78' }, horzLine: { color: '#6d5bd0', labelBackgroundColor: '#3b2f78' } },
    });
    const s = chart.addSeries(CandlestickSeries, { upColor: '#2dd4bf', downColor: '#f43f5e', borderVisible: false, wickUpColor: '#2dd4bf', wickDownColor: '#f43f5e', priceFormat: { type: 'price', precision: decimals, minMove: 1 / 10 ** decimals } });
    const v = chart.addSeries(HistogramSeries, { priceFormat: { type: 'volume' }, priceScaleId: 'vol', color: 'rgba(139,92,246,0.25)' });
    chart.priceScale('vol').applyOptions({ scaleMargins: { top: 0.85, bottom: 0 } });
    chartRef.current = chart; seriesRef.current = s; volRef.current = v; plRef.current = [];
    return () => { chart.remove(); chartRef.current = null; };
  }, [decimals]);

  useEffect(() => {
    let stop = false;
    const load = async (fit) => {
      try {
        const { source, data } = await klines(symbol, interval);
        if (stop || !seriesRef.current) return;
        seriesRef.current.setData(data);
        volRef.current.setData(data.map((d) => ({ time: d.time, value: d.value, color: d.close >= d.open ? 'rgba(45,212,191,0.25)' : 'rgba(244,63,94,0.25)' })));
        if (fit) chartRef.current.timeScale().fitContent();
        setSource(source); setErr('');
      } catch (e) { if (!stop) setErr('reference chart data unavailable'); }
    };
    load(true);
    const t = setInterval(() => load(false), 15000);
    return () => { stop = true; clearInterval(t); };
  }, [symbol, interval, decimals]);

  useEffect(() => {
    const s = seriesRef.current;
    if (!s) return;
    plRef.current.forEach((p) => s.removePriceLine(p));
    plRef.current = [];
    if (mark) plRef.current.push(s.createPriceLine({ price: mark, color: '#a78bfa', lineWidth: 1, lineStyle: LineStyle.Dotted, axisLabelVisible: true, title: 'Umbra mark' }));
    for (const l of lines || []) plRef.current.push(s.createPriceLine({ price: l.price, color: l.color, lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: true, title: l.title }));
  }, [mark, lines, decimals]);

  return (
    <div className="chart-wrap">
      <div className="chart-toolbar">
        {INTERVALS.map((i) => <button key={i} className={i === interval ? 'on' : ''} onClick={() => setIntervalV(i)}>{i}</button>)}
        <span className="muted small chart-src">{err || `Index candles: ${source} (reference only) · mark = Umbra on-chain oracle`}</span>
      </div>
      <div className="chart" ref={el} data-testid="chart" />
    </div>
  );
}
