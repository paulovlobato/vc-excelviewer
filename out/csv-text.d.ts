export interface CsvOptions {
    separator: string;
    quoteMark: string;
}
export type CsvValue = string | number | null | undefined;
export function replaceField(record: string, column: number, value: string, expected: CsvValue[],
    options: CsvOptions): { text?: string, error?: 'moved' | 'unwritable' };
export function sameRecord(record: string, expected: CsvValue[], options: CsvOptions): boolean;
