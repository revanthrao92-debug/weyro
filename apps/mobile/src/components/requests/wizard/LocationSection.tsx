import { View } from 'react-native';
import { LocationField, type PickedLocation } from '@/maps';
import { type RequestErrorMap, type ServiceConfig, type SpareFulfillment } from '../serviceRequestConfig';

import { Question } from './BoxField';
import { OptionBoxes } from './OptionBoxes';
import { styles } from './wizardStyles';
import { SavedPlace } from './WizardParts';

const FULFILMENT: { value: SpareFulfillment; label: string }[] = [
  { value: 'PICKUP', label: 'Pick up from dealer' },
  { value: 'DELIVERY', label: 'Deliver to me' },
];

export function LocationSection({ config, location, dropoff, savedLocation, errors, spareFulfillment, setSpareFulfillment, setPicker, clearError }: {
  config: ServiceConfig;
  location: PickedLocation | null;
  dropoff: PickedLocation | null;
  savedLocation: PickedLocation | null;
  errors: RequestErrorMap;
  spareFulfillment: SpareFulfillment;
  setSpareFulfillment: (value: SpareFulfillment) => void;
  setPicker: (picker: 'pickup' | 'dropoff' | null) => void;
  clearError: (key: string) => void;
}) {
  return (
    <>
      {config.locationMode === 'trip' ? (
        <View style={styles.places}>
          <LocationField
            rounded
            label="Pickup point"
            value={location}
            placeholder="Where is the vehicle now?"
            onPress={() => setPicker('pickup')}
            error={errors.location}
            hint="Confirm the pickup point. Drag the pin to fine-tune."
          />
          <LocationField
            rounded
            label="Destination"
            value={dropoff}
            placeholder="Where should it be towed?"
            onPress={() => setPicker('dropoff')}
            error={errors.dropoff}
            hint="The destination can be a garage or any address."
          />
        </View>
      ) : config.locationMode === 'spare' ? (
        <>
          <Question label="Fulfilment">
            <OptionBoxes
              options={FULFILMENT}
              value={spareFulfillment}
              onChange={(next) => {
                setSpareFulfillment(next as SpareFulfillment);
                clearError('location');
              }}
              perRow={2}
            />
          </Question>
          <View style={styles.places}>
            {spareFulfillment === 'PICKUP' ? (
              savedLocation ? (
                <SavedPlace
                  place={savedLocation}
                  detail="Dealers use this to judge distance. No delivery needed."
                />
              ) : (
                <LocationField
                  rounded
                  label="Your location"
                  value={location}
                  placeholder="Set where you will collect the part"
                  onPress={() => setPicker('pickup')}
                  error={errors.location}
                  hint="Needed to find dealers near you."
                />
              )
            ) : (
              <LocationField
                rounded
                label="Delivery address"
                value={location ?? savedLocation}
                placeholder="Where should the part be delivered?"
                onPress={() => setPicker('pickup')}
                error={errors.location}
                hint={
                  savedLocation && !location
                    ? `Using saved address · ${savedLocation.label ?? 'Saved'}`
                    : 'The dealer quotes delivery to this address.'
                }
              />
            )}
          </View>
        </>
      ) : (
        <View style={styles.places}>
          <LocationField
            rounded
            label={config.locationLabel}
            value={
              config.requiresExplicitLocation
                ? location
                : location ?? savedLocation
            }
            placeholder={
              config.requiresExplicitLocation
                ? `Set ${config.locationLabel.toLowerCase()}`
                : 'Choose a location'
            }
            onPress={() => setPicker('pickup')}
            error={errors.location}
            hint={
              !location && savedLocation && !config.requiresExplicitLocation
                ? `Using saved address · ${savedLocation.label ?? 'Saved'}`
                : config.locationHelp
            }
          />
        </View>
      )}
    </>
  );
}
