import { SectionHead } from '@/components/ui';
import { PhotoPicker } from '../PhotoPicker';
import type { UploadedImage } from '@/services/uploads';
import { type DraftValues, type RequestErrorMap, type ServiceConfig } from '../serviceRequestConfig';

import { BoxField, Question } from './BoxField';
import { FieldBlock } from './WizardParts';

export function DetailsStep({ config, values, errors, setValue, photos, setPhotos, uploading, setUploading }: {
  config: ServiceConfig;
  values: DraftValues;
  errors: RequestErrorMap;
  setValue: (key: string, value: string) => void;
  photos: UploadedImage[];
  setPhotos: (images: UploadedImage[]) => void;
  uploading: boolean;
  setUploading: (busy: boolean) => void;
}) {
  // Rounded boxes for "Report damage" only; ask Revanth before switching the other forms (24 Dec 2026).
  const boxed = config.category === 'REPAIR';
  const Field = boxed ? BoxField : FieldBlock;
  const photoPicker = config.photos ? (
    <PhotoPicker
      images={photos}
      onChange={setPhotos}
      max={config.photos.max}
      onUploadingChange={setUploading}
      helper={
        uploading ? 'Uploading photos…' : config.photos.help
      }
    />
  ) : null;
  return (
    <>
      {boxed ? null : <SectionHead title={config.detailsTitle} />}
      {config.fields.map((field) => (
        <Field
          key={field.key}
          field={field}
          value={values[field.key] ?? ''}
          error={errors[field.key]}
          onChange={(next) => setValue(field.key, next)}
        />
      ))}

      {config.photos && boxed ? <Question label={config.photos.label}>{photoPicker}</Question> : null}
      {config.photos && !boxed ? (
        <>
          <SectionHead title={config.photos.label} />
          {photoPicker}
        </>
      ) : null}
    </>
  );
}
