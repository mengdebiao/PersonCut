import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './select';

export function SelectField({ label, value, options, disabled, className, onValueChange }: {
  label: string; value: string; options: readonly { value: string; label: string }[];
  disabled?: boolean; className?: string; onValueChange: (value: string) => void;
}) {
  return <Select value={value} onValueChange={onValueChange} disabled={disabled}>
    <SelectTrigger aria-label={label} className={className}><SelectValue /></SelectTrigger>
    <SelectContent>{options.map(option => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}</SelectContent>
  </Select>;
}
