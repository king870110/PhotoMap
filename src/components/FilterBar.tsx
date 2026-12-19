import React from 'react';
import { Calendar, Search, X } from 'lucide-react';
import type { FilterTab } from '../types/photo';

interface FilterBarProps {
  tab: FilterTab;
  onChangeTab: (tab: FilterTab) => void;
  keyword: string;
  onChangeKeyword: (value: string) => void;
  dateFrom: string;
  dateTo: string;
  onChangeDateFrom: (value: string) => void;
  onChangeDateTo: (value: string) => void;
  counts: {
    all: number;
    located: number;
    missing: number;
    skipped: number;
  };
  onClearFilters: () => void;
}

export const FilterBar: React.FC<FilterBarProps> = ({
  tab,
  onChangeTab,
  keyword,
  onChangeKeyword,
  dateFrom,
  dateTo,
  onChangeDateFrom,
  onChangeDateTo,
  counts,
  onClearFilters,
}) => {
  const hasActiveFilter = Boolean(keyword || dateFrom || dateTo);

  const tabs: { id: FilterTab; label: string; count: number; warn?: boolean }[] = [
    { id: 'all', label: '全部', count: counts.all },
    { id: 'located', label: '已定位', count: counts.located },
    { id: 'missing', label: '無定位', count: counts.missing, warn: counts.missing > 0 },
    { id: 'skipped', label: '已略過', count: counts.skipped, warn: counts.skipped > 0 },
  ];

  return (
    <div className="pm-filter-bar">
      <div className="pm-search-box">
        <Search size={14} className="pm-search-icon" />
        <input
          type="text"
          placeholder="搜尋檔名或資料夾..."
          value={keyword}
          onChange={(e) => onChangeKeyword(e.target.value)}
        />
        {keyword && (
          <button
            type="button"
            className="pm-clear-input"
            onClick={() => onChangeKeyword('')}
            aria-label="清除關鍵字"
          >
            <X size={13} />
          </button>
        )}
      </div>

      <div className="pm-date-row">
        <Calendar size={13} className="pm-date-icon" />
        <input
          type="date"
          value={dateFrom}
          onChange={(e) => onChangeDateFrom(e.target.value)}
          aria-label="起始日期"
        />
        <span className="pm-date-sep">~</span>
        <input
          type="date"
          value={dateTo}
          onChange={(e) => onChangeDateTo(e.target.value)}
          aria-label="結束日期"
        />
        {hasActiveFilter && (
          <button
            type="button"
            className="pm-link-btn"
            onClick={onClearFilters}
          >
            重設
          </button>
        )}
      </div>

      <div className="pm-tabs" role="tablist">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            className={`pm-tab${tab === t.id ? ' is-active' : ''}${
              t.warn ? ' has-warn' : ''
            }`}
            onClick={() => onChangeTab(t.id)}
          >
            <span>{t.label}</span>
            <span className="pm-tab-count">{t.count}</span>
          </button>
        ))}
      </div>
    </div>
  );
};
