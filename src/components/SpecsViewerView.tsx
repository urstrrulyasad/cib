import { useEffect, useState } from 'react';
import { apiErrorMessage } from '../lib/api-error';
import { fetchSpecMarkdown } from '../lib/cib-api';

interface SpecsViewerViewProps {
  specs: Array<{ slug: string; title: string }>;
}

export function SpecsViewerView({ specs }: SpecsViewerViewProps) {
  const [selectedSlug, setSelectedSlug] = useState(specs[0]?.slug ?? '00-master-architecture');
  const [content, setContent] = useState('');
  const [title, setTitle] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    async function load() {
      setLoading(true);
      setError(null);
      try {
        const res = await fetchSpecMarkdown(selectedSlug);
        if (active) {
          setTitle(res.title);
          setContent(res.content);
        }
      } catch (err) {
        if (active) {
          setError(apiErrorMessage(err, 'Failed to load architecture specification.'));
        }
      } finally {
        if (active) setLoading(false);
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [selectedSlug]);

  return (
    <div className="grid-sidebar-split" style={{ gridTemplateColumns: '320px 1fr' }}>
      <div className="surface" style={{ padding: 14 }}>
        <div style={{ fontWeight: 600, fontSize: 14, padding: '4px 8px 10px' }}>
          Java 25 &amp; Spring Boot 4.0.x Plan
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          {specs.map((spec) => (
            <button
              key={spec.slug}
              type="button"
              onClick={() => setSelectedSlug(spec.slug)}
              style={{
                textAlign: 'left',
                padding: '9px 10px',
                borderRadius: 6,
                border: 'none',
                cursor: 'pointer',
                fontSize: 13,
                fontFamily: 'var(--font-body)',
                background: selectedSlug === spec.slug ? 'var(--navy-rail)' : 'transparent',
                color: selectedSlug === spec.slug ? '#ffffff' : 'var(--text-primary)',
                fontWeight: selectedSlug === spec.slug ? 600 : 400,
              }}
            >
              {spec.title}
            </button>
          ))}
        </div>
      </div>

      <div className="surface">
        <div className="surface-header">
          <div>
            <h2 className="surface-title">{title || 'Architecture Specification'}</h2>
            <p className="surface-sub">Source file: docs/plan/{selectedSlug}.md</p>
          </div>
        </div>
        {error && <div className="banner banner-error">{error}</div>}
        {loading ? (
          <p style={{ color: 'var(--text-muted)' }}>Loading specification markdown...</p>
        ) : (
          <div className="spec-body">{content}</div>
        )}
      </div>
    </div>
  );
}
