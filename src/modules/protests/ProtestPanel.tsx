/** Panel `protests`: alle gemeldeten Proteste, Demonstrationen und Streiks; Zähler im Rahmen des Bereichs. */
import { useState } from 'react';
import { usePanelFrame } from '@/shell/slots';
import { ProtestList } from './ProtestList';

export default function ProtestPanel() {
  const [count, setCount] = useState<number | undefined>(undefined);
  usePanelFrame({ count });
  return <ProtestList onCount={setCount} />;
}
