import { Monitor, Moon, Sun } from 'lucide-react';
import { useTheme } from './ThemeProvider';
import { Button } from './ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from './ui/dropdown-menu';

const options = [
  { value: 'light', label: '明亮模式', icon: Sun },
  { value: 'dark', label: '暗黑模式', icon: Moon },
  { value: 'system', label: '跟随系统', icon: Monitor },
] as const;

export function ThemeMenu() {
  const { mode, resolved, setMode } = useTheme();
  const selected = options.find(option => option.value === mode)!;
  const Icon = selected.icon;
  const description = `外观：${selected.label}${mode === 'system' ? `（当前${resolved === 'dark' ? '暗黑' : '明亮'}）` : ''}`;

  return <DropdownMenu modal={false}>
    <DropdownMenuTrigger asChild>
      <Button variant="ghost" size="icon" className="theme-toggle h-8 w-8" type="button" aria-label={description} title={description}>
        <Icon aria-hidden="true" />
      </Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end" className="w-40">
      <DropdownMenuRadioGroup value={mode} onValueChange={value => {
        if (value === 'light' || value === 'dark' || value === 'system') setMode(value);
      }}>
        {options.map(({ value, label, icon: ItemIcon }) => <DropdownMenuRadioItem key={value} value={value}>
          <ItemIcon aria-hidden="true" /><span>{label}</span>
        </DropdownMenuRadioItem>)}
      </DropdownMenuRadioGroup>
    </DropdownMenuContent>
  </DropdownMenu>;
}
