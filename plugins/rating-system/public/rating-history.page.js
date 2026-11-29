import { addPage, load, NamedPage } from '@hydrooj/ui-default';
import './rating-history.css';

function readPoints(root) {
    return Array.from(root.querySelectorAll('tbody tr'), (row) => ({
        time: Number(row.dataset.time),
        before: Number(row.dataset.before),
        after: Number(row.dataset.after),
        title: row.cells[0].textContent.trim(),
        date: row.cells[1].textContent.trim(),
        rank: row.cells[2].textContent.trim(),
    }));
}

function ratingScale(points) {
    let low = Infinity;
    let high = 0;
    for (const point of points) {
        low = Math.min(low, point.after);
        high = Math.max(high, point.after);
    }
    const pad = Math.max(75, (high - low) * 0.08);
    const unit = 10 ** Math.floor(Math.log10(pad));
    return { min: Math.max(0, Math.floor((low - pad) / unit) * unit), max: Math.ceil((high + pad) / unit) * unit };
}

function tooltipContent(points) {
    const card = document.createElement('div');
    card.className = 'rating-history-tip';
    for (const point of points) {
        const title = document.createElement('strong');
        title.className = 'rating-history-tip__title';
        title.textContent = point.title;
        const delta = point.after - point.before;
        const fields = document.createElement('dl');
        for (const [key, value] of [
            ['结束时间', point.date], ['计分排名', point.rank], ['等级分', point.before + ' → ' + point.after],
            ['变化', (delta > 0 ? '+' : '') + delta],
        ]) {
            const label = document.createElement('dt');
            const text = document.createElement('dd');
            label.textContent = key;
            text.textContent = value;
            if (key === '变化') text.className = 'rating-history__change--' + (delta > 0 ? 'up' : delta < 0 ? 'down' : 'even');
            fields.append(label, text);
        }
        card.append(title, fields);
    }
    return card;
}

function drawHistory(root, echarts) {
    const plot = root.querySelector('.rating-history__plot');
    const reader = root.querySelector('[role=status]');
    const points = readPoints(root);
    const tiers = JSON.parse(root.dataset.ratingTiers);
    const bands = tiers.filter((tier, i) => !i || tier.color !== tiers[i - 1].color);
    const scale = ratingScale(points);
    const boundaries = bands.map((b) => b.min).filter((n) => n > scale.min && n < scale.max);
    const ticks = boundaries.length > 1 ? [scale.min, ...boundaries, scale.max] : undefined;
    const first = points[0].time;
    const last = points[points.length - 1].time;
    const day = 86400000;
    const span = last - first;
    const format = new Intl.DateTimeFormat('zh-CN', { timeZone: root.dataset.timeZone,
        ...(span > 180 * day ? { year: 'numeric', month: 'short' } : span < day && span
            ? { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }
            : { month: 'short', day: 'numeric' }) });
    const colors = getComputedStyle(root);
    const ink = colors.getPropertyValue('--rh-ink').trim();
    const gridColor = colors.getPropertyValue('--rh-grid').trim();
    const samePosition = new Map();
    const data = points.map((point, i) => {
        const key = point.time + '/' + point.after;
        if (!samePosition.has(key)) samePosition.set(key, []);
        samePosition.get(key).push(point);
        const band = bands.find((b, j) => !bands[j + 1] || point.after < bands[j + 1].min);
        return {
            value: [span ? point.time : 0, point.after], symbolSize: i === points.length - 1 ? 9 : 7,
            itemStyle: { color: '#fff', borderWidth: 2, borderColor: band.color },
        };
    });
    const areas = [];
    bands.forEach((band, i) => {
        const bottom = Math.max(scale.min, band.min);
        const top = Math.min(scale.max, bands[i + 1]?.min ?? scale.max);
        if (bottom < top) areas.push([{ yAxis: bottom, itemStyle: { color: band.color, opacity: 0.26 } }, { yAxis: top }]);
    });
    plot.hidden = false;
    const chart = echarts.init(plot, null, { locale: 'ZH' });
    let compact = plot.clientWidth < 500;
    chart.setOption({
        animation: false, textStyle: { fontFamily: colors.fontFamily, color: ink },
        grid: { top: 14, right: 16, bottom: 33, left: 44, outerBoundsMode: 'none' },
        xAxis: {
            ...(span ? { type: 'time', min: first - span * 0.025, max: last + span * 0.025 }
                : { type: 'category', data: [first], boundaryGap: true }),
            splitNumber: compact ? 3 : 6,
            axisLabel: { color: ink, fontSize: 11, margin: 11, hideOverlap: true, formatter: (value) => format.format(span ? value : first) },
            splitLine: { show: true, lineStyle: { color: gridColor } },
            axisLine: { show: true, lineStyle: { color: gridColor } }, axisTick: { show: false },
        },
        yAxis: { type: 'value', ...scale, splitNumber: 4,
            axisLabel: { color: ink, fontSize: 11, customValues: ticks, hideOverlap: true, formatter: (v) => String(v) },
            splitLine: { lineStyle: { color: gridColor } }, axisTick: { show: false, customValues: ticks } },
        tooltip: { trigger: 'item', triggerOn: 'mousemove|click', confine: true, enterable: false, transitionDuration: 0,
            backgroundColor: colors.getPropertyValue('--rh-surface').trim(), borderColor: gridColor, padding: 0,
            textStyle: { color: ink }, extraCssText: 'max-width:calc(100% - 12px);white-space:normal;pointer-events:none;z-index:5;',
            formatter: (item) => {
                const p = points[item.dataIndex];
                return tooltipContent(samePosition.get(p.time + '/' + p.after));
            } },
        series: [{ type: 'line', data, showAllSymbol: true, showSymbol: true, symbol: 'circle',
            lineStyle: { color: '#e7971b', width: 2.5 }, emphasis: { scale: 1.5 },
            markArea: { silent: true, label: { show: false }, data: areas } }],
    });
    let selected = points.length - 1;
    function select(index) {
        selected = Math.max(0, Math.min(points.length - 1, index));
        chart.dispatchAction({ type: 'showTip', seriesIndex: 0, dataIndex: selected });
        const p = points[selected];
        const delta = p.after - p.before;
        reader.textContent = p.title + '，' + p.date + '，' + p.rank + '，等级分从 ' + p.before + ' 到 ' + p.after
            + '，变化 ' + (delta > 0 ? '+' : '') + delta;
    }
    chart.on('mouseover', (item) => { if (item.componentType === 'series') selected = item.dataIndex; });
    plot.addEventListener('focus', () => { if (plot.matches(':focus-visible')) select(selected); });
    plot.addEventListener('blur', () => chart.dispatchAction({ type: 'hideTip' }));
    plot.addEventListener('keydown', (event) => {
        const moves = { ArrowLeft: selected - 1, ArrowRight: selected + 1, Home: 0, End: points.length - 1 };
        if (Object.hasOwn(moves, event.key)) { event.preventDefault(); select(moves[event.key]); }
        if (event.key === 'Escape') chart.dispatchAction({ type: 'hideTip' });
    });
    const observer = new ResizeObserver(() => {
        if (!plot.isConnected) { observer.disconnect(); chart.dispose(); return; }
        if (!plot.clientWidth) return;
        chart.resize();
        const narrow = plot.clientWidth < 500;
        if (narrow !== compact) {
            compact = narrow;
            chart.setOption({ xAxis: { splitNumber: narrow ? 3 : 6 } });
        }
    });
    observer.observe(plot);
}

addPage(new NamedPage('user_detail', async () => {
    const root = document.querySelector('.rating-history');
    if (!root?.querySelector('tbody tr')) return;
    try {
        drawHistory(root, await load('echarts'));
    } catch (error) {
        root.querySelector('.rating-history__plot').hidden = true;
        root.querySelector('details').open = true;
        console.warn('Rating 走势图未能加载', error);
    }
}));
