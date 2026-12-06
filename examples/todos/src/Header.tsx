import { useViewer } from './useViewer';

export function Header() {
  const viewer = useViewer();
  return (
    <header>
      <img src={viewer.avatar({ size: 32 })} alt="" width={32} height={32} /> Hello, {viewer.name}
    </header>
  );
}
