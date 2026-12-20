import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Search } from 'lucide-react';

export interface DropdownOption {
  value: string;
  label: string;
  badge?: string;
  subtitle?: string;
}

interface JiraDropdownProps {
  ariaLabel: string;
  value: string;
  options: DropdownOption[];
  onChange: (value: string) => void;
  prefixLabel?: string;
  searchable?: boolean;
  searchPlaceholder?: string;
  align?: 'left' | 'right';
  compact?: boolean;
  triggerMaxWidthClass?: string;
  menuWidthClass?: string;
}

/**
 * Custom Atlassian Design System (ADS) inspired popover select dropdown.
 * Replaces native OS `<select>` elements with a polished, searchable,
 * keyboard-accessible, Light/Dark themed popover menu matching Jira Cloud.
 */
export function JiraDropdown({
  ariaLabel,
  value,
  options,
  onChange,
  prefixLabel,
  searchable = false,
  searchPlaceholder = 'Search...',
  align = 'left',
  compact = false,
  triggerMaxWidthClass = 'max-w-[240px]',
  menuWidthClass = 'w-72',
}: JiraDropdownProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const selectedOption = useMemo(
    () => options.find((opt) => opt.value === value) || options[0] || null,
    [options, value]
  );

  const filteredOptions = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) {
      return options;
    }
    return options.filter(
      (opt) =>
        opt.label.toLowerCase().includes(q) ||
        (opt.badge && opt.badge.toLowerCase().includes(q)) ||
        (opt.subtitle && opt.subtitle.toLowerCase().includes(q))
    );
  }, [options, query]);

  // Close on outside click or Escape key
  useEffect(() => {
    if (!open) {
      return;
    }

    const handlePointerDown = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
      } else if (event.key === 'ArrowDown') {
        event.preventDefault();
        setActiveIndex((prev) =>
          filteredOptions.length === 0 ? 0 : (prev + 1) % filteredOptions.length
        );
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        setActiveIndex((prev) =>
          filteredOptions.length === 0
            ? 0
            : (prev - 1 + filteredOptions.length) % filteredOptions.length
        );
      } else if (event.key === 'Enter' && filteredOptions[activeIndex]) {
        event.preventDefault();
        onChange(filteredOptions[activeIndex].value);
        setOpen(false);
        setQuery('');
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [activeIndex, filteredOptions, onChange, open]);

  // Auto-focus search input and highlight active selection when opening
  useEffect(() => {
    if (open) {
      const idx = filteredOptions.findIndex((o) => o.value === value);
      setActiveIndex(idx >= 0 ? idx : 0);
      if (searchable) {
        window.setTimeout(() => searchInputRef.current?.focus(), 20);
      }
    } else {
      setQuery('');
    }
  }, [open, searchable]);

  const handleSelect = (nextValue: string) => {
    onChange(nextValue);
    setOpen(false);
    setQuery('');
  };

  return (
    <div ref={containerRef} className="relative inline-block max-w-full min-w-0">
      {/* Trigger Button */}
      <button
        type="button"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
        className={`vox-btn-secondary inline-flex max-w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-lg text-left transition ${
          compact ? 'px-2.5 py-1 text-[11px]' : 'px-2.5 py-1.5 text-xs'
        } ${open ? 'vox-dropdown-trigger-open' : ''}`}
      >
        {prefixLabel && (
          <span className="vox-text-muted shrink-0 font-semibold">{prefixLabel}</span>
        )}
        {selectedOption?.badge && (
          <span className="vox-lozenge-brand shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] font-bold">
            {selectedOption.badge}
          </span>
        )}
        <span className={`vox-text min-w-0 truncate font-semibold ${triggerMaxWidthClass}`}>
          {selectedOption?.label || 'Select...'}
        </span>
        <ChevronDown
          className={`vox-text-muted ml-0.5 h-3.5 w-3.5 shrink-0 transition-transform duration-150 ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>

      {/* Popover Menu */}
      {open && (
        <div
          role="listbox"
          aria-label={ariaLabel}
          className={`vox-dropdown-menu vox-card-enter absolute z-50 mt-1.5 overflow-hidden rounded-xl ${menuWidthClass} max-w-[calc(100vw-2rem)] ${
            align === 'right' ? 'left-0 sm:right-0 sm:left-auto' : 'left-0'
          }`}
        >
          {searchable && (
            <div className="vox-divider border-b p-2">
              <div className="relative flex items-center">
                <Search className="vox-text-muted pointer-events-none absolute left-2.5 h-3.5 w-3.5" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setActiveIndex(0);
                  }}
                  placeholder={searchPlaceholder}
                  className="vox-input w-full rounded-lg py-1.5 pr-2.5 pl-8 text-xs"
                />
              </div>
            </div>
          )}

          <div className="vox-scroll max-h-64 overflow-y-auto p-1.5">
            {filteredOptions.length === 0 ? (
              <div className="vox-text-muted px-3 py-4 text-center text-xs">
                No matching options
              </div>
            ) : (
              filteredOptions.map((opt, idx) => {
                const isSelected = opt.value === value;
                const isFocused = idx === activeIndex;

                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => handleSelect(opt.value)}
                    className={`vox-dropdown-item flex w-full cursor-pointer items-center justify-between gap-2.5 rounded-lg px-2.5 py-2 text-left transition ${
                      isSelected
                        ? 'vox-dropdown-item-selected'
                        : isFocused
                          ? 'vox-dropdown-item-active'
                          : ''
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      {opt.badge && (
                        <span className="vox-lozenge-brand flex min-w-[44px] shrink-0 items-center justify-center rounded px-1.5 py-0.5 font-mono text-[10px] font-bold">
                          {opt.badge}
                        </span>
                      )}
                      <div className="min-w-0">
                        <p className="vox-text truncate text-xs font-semibold leading-tight">
                          {opt.label}
                        </p>
                        {opt.subtitle && (
                          <p className="vox-text-muted mt-0.5 truncate text-[11px] leading-tight">
                            {opt.subtitle}
                          </p>
                        )}
                      </div>
                    </div>

                    {isSelected && (
                      <Check className="h-3.5 w-3.5 shrink-0 text-[#0C66E4]" />
                    )}
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
