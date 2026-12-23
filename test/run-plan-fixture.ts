/** A task with DLV1 and DLV2 closed, DLV7, DLV3 and DLV4 open, DLV8 retired, and the given rows as its Run Plan. */
export const plannedTask = (rows: readonly string[]): string => `# Task: demo

- **Size**: M

## Run Plan
*Una nota, che non è una riga della tabella.*

| Run | DLV | Model | Effort |
| --- | --- | --- | --- |
${rows.join('\n')}

## Deliverables Checklist

- [x] DLV1 · uno
- [x] DLV2 · req DLV1 · due
- [ ] DLV7 · req DLV1 · sette
- [ ] DLV3 · req DLV1 · tre
- [ ] DLV4 · req DLV3 · quattro

Retired: DLV8
`;
