import { urgencyLabel, type ServiceConfig, type Urgency } from '../serviceRequestConfig';

import { Question } from './BoxField';
import { OptionBoxes } from './OptionBoxes';

const URGENCIES: Urgency[] = ['NORMAL', 'URGENT', 'EMERGENCY'];

export function DispatchSection({ config, urgency, setUrgency, setFormError }: {
  config: ServiceConfig;
  urgency: Urgency;
  setUrgency: (urgency: Urgency) => void;
  setFormError: (message: string | null) => void;
}) {
  if (config.urgencyMode !== 'select') return null;
  return (
    <Question label="Urgency">
      <OptionBoxes
        options={URGENCIES.map((value) => ({ value, label: urgencyLabel(value) }))}
        value={urgency}
        onChange={(next) => {
          setUrgency(next as Urgency);
          setFormError(null);
        }}
        perRow={3}
      />
    </Question>
  );
}
