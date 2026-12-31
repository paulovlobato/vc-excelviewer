export interface CsvOptions {
    separator: string;
    quoteMark: string;
}
export function replaceField(record: string, column: number, value: string, expected: string | number | null | undefined,
    options: CsvOptions): { text?: string, error?: 'moved' | 'unwritable' };
