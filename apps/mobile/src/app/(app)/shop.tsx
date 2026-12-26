import { FEATURES } from '@/config/features';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Keyboard, Text, View, Pressable, StyleSheet } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { type SparePart } from '@/hooks/useParts';
import { usePagedList } from '@/hooks/usePagedList';
import {
  Package,
  Wrench,
  Disc3,
  Settings2,
  Zap,
  Car,
  Filter,
  ClipboardCheck,
} from 'lucide-react-native';
import { Button, Input, ScreenContainer, Card, StatusPill, EmptyState, Skeleton, FilterBar, AdBanner, FadeSlideIn, PressableScale, ErrorState } from '@/components/ui';
import { palette, spacing, typography } from '@/theme';
import { Image } from 'expo-image';
import { useRefreshControl } from '@/hooks/useRefreshControl';
import { formatRupees } from '@/utils/format';

const CATEGORIES = [
  { label: 'Engine', Icon: Wrench },
  { label: 'Brakes', Icon: Disc3 },
  { label: 'Suspension', Icon: Settings2 },
  { label: 'Electrical', Icon: Zap },
  { label: 'Body Parts', Icon: Car },
  { label: 'Filters', Icon: Filter },
];

export default function ShopScreen() {
  const [search, setSearch] = useState('');
  const [make, setMake] = useState('');
  const [typing, setTyping] = useState(false);
  const router = useRouter();
  // Search after typing pauses, not on every keystroke.
  const [query, setQuery] = useState({ search, make });
  useEffect(() => {
    const t = setTimeout(() => setQuery({ search: search.trim(), make: make.trim() }), 300);
    return () => clearTimeout(t);
  }, [search, make]);
  // Every matching part, page by page (the API sends 20 at a time); old results stay while a search loads.
  const { items: parts, data, isLoading, isError, refetch, loadMore, isLoadingMore } = usePagedList<SparePart>(
    ['parts'],
    '/spare-parts',
    query,
    { keepPrevious: true },
  );
  const refreshControl = useRefreshControl(refetch);

  // While searching only the boxes and the parts show, so the results fit above the keyboard.
  const searching = typing || Boolean(search || make);
  const listRef = useRef<FlatList>(null);
  // The keyboard, not the box's focus: Android's Back hides the keyboard but leaves the box focused.
  // Only while the Shop is in front, or typing on another page would scroll it to the top.
  useFocusEffect(
    useCallback(() => {
      const listeners = [
        Keyboard.addListener('keyboardDidShow', () => setTyping(true)),
        Keyboard.addListener('keyboardDidHide', () => setTyping(false)),
      ];
      return () => {
        listeners.forEach((listener) => listener.remove());
        setTyping(false);
      };
    }, []),
  );
  useEffect(() => {
    if (searching) listRef.current?.scrollToOffset({ offset: 0, animated: false });
  }, [searching]);

  if (isLoading) {
    return (
      <ScreenContainer chrome="dark">
        <View style={styles.header}>
          <Text style={styles.eyebrow}>Spare parts</Text>
          <Text style={styles.title}>Find the right part</Text>
        </View>
        {[0, 1, 2].map((i) => (
          <Card key={i} style={styles.skeletonCard}>
            <Skeleton width="100%" height={22} />
            <Skeleton width="60%" height={14} style={{ marginTop: spacing.sm }} />
            <Skeleton width="40%" height={12} style={{ marginTop: spacing.xs }} />
          </Card>
        ))}
      </ScreenContainer>
    );
  }

  // Not in the list: Android slides a list to the focused box, which pushed it off the screen.
  const top = (
    <View style={styles.top}>
      {typing ? null : (
        <View style={styles.header}>
          <Text style={styles.eyebrow} maxFontSizeMultiplier={1.6}>Spare parts</Text>
          <Text style={styles.title} maxFontSizeMultiplier={1.3}>Find the right part</Text>
          <Text style={styles.subtitle} maxFontSizeMultiplier={1.6}>Genuine parts from verified dealers.</Text>
        </View>
      )}
      <FilterBar>
        <View style={styles.filterBar}>
          <Input
            label="Search"
            placeholder="Search parts..."
            value={search}
            onChangeText={setSearch}
            autoCapitalize="words"
            containerStyle={styles.filterField}
          />
          <Input
            label="Make"
            placeholder="Make (e.g. Maruti)"
            value={make}
            onChangeText={setMake}
            autoCapitalize="characters"
            containerStyle={styles.filterField}
          />
        </View>
      </FilterBar>
    </View>
  );

  const header = searching ? undefined : (
    <View>
      {/* Category tiles */}
      <View style={styles.catGrid}>
        {CATEGORIES.map((c) => (
          <Pressable
            key={c.label}
            onPress={() => router.push(`/requests/create?category=SPARE_PART`)}
            accessibilityRole="button"
            accessibilityLabel={c.label}
            className="active:opacity-70"
            style={styles.catTile}
          >
            <View style={styles.catIconWrap}>
              <c.Icon size={20} color={palette.textSecondary} strokeWidth={1.7} />
            </View>
            <Text style={styles.catLabel} maxFontSizeMultiplier={1.7}>
              {c.label}
            </Text>
          </Pressable>
        ))}
      </View>

      {/* Rare-part request banner */}
      <Pressable
        onPress={() => router.push('/requests/create?category=SPARE_PART')}
        accessibilityRole="button"
        accessibilityLabel="Can't find what you need? Upload a photo"
        className="active:opacity-90"
        style={styles.rareBanner}
      >
        <View style={{ flex: 1 }}>
          <Text style={styles.rareTitle} maxFontSizeMultiplier={2}>Can&apos;t find what you need?</Text>
          <Text style={styles.rareSub} maxFontSizeMultiplier={2}>
            Upload a photo and let dealers find it for you.
          </Text>
          <Text style={styles.rareCtaText}>Upload a photo</Text>
        </View>
      </Pressable>
    </View>
  );

  return (
    <ScreenContainer chrome="dark" padded={false}>
      {top}
      <FlatList
        ref={listRef}
        refreshControl={refreshControl}
        data={parts}
        keyExtractor={(item) => item.id}
        contentContainerStyle={styles.list}
        keyboardShouldPersistTaps="handled"
        onEndReached={loadMore}
        onEndReachedThreshold={0.5}
        ListHeaderComponent={header}
        ListEmptyComponent={
          isError && !data ? (
            <ErrorState message="Check your connection and try again." onRetry={() => void refetch()} />
          ) : (
            <EmptyState
              icon={<Package size={28} color={palette.textMuted} />}
              title="No parts found"
              message="Try other words, or let dealers find it for you."
              action={
                <Button title="Upload a photo" onPress={() => router.push('/requests/create?category=SPARE_PART')} />
              }
            />
          )
        }
        ListFooterComponent={
          parts.length > 0 ? (
            <View style={{ marginTop: spacing.md }}>
              {isLoadingMore ? <ActivityIndicator color={palette.textMuted} style={{ marginBottom: spacing.md }} /> : null}
              {FEATURES.ads ? <AdBanner placement="shop-section" /> : null}
            </View>
          ) : undefined
        }
        renderItem={({ item, index }) => (
          <FadeSlideIn delay={Math.min(index, 6) * 50}>
            <PartCard part={item} onPress={() => router.push(`/shop/${item.id}`)} />
          </FadeSlideIn>
        )}
      />
    </ScreenContainer>
  );
}

function PartCard({ part, onPress }: { part: any; onPress: () => void }) {
  return (
    <PressableScale
      style={styles.card}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`Part ${part.name}, ₹${Number(part.price).toLocaleString("en-IN")}`}
      scaleTo={0.98}
    >
      <View style={styles.cardContent}>
        {part.imageUrl ? (
          <Image
            source={{ uri: part.imageUrl }}
            style={styles.partPhoto}
            contentFit="cover"
            transition={120}
          />
        ) : (
          <View style={[styles.partPhoto, styles.partPhotoEmpty]}>
            {part.kind === 'PACKAGE' ? (
              <ClipboardCheck size={24} color={palette.textMuted} strokeWidth={1.6} />
            ) : (
              <Package size={24} color={palette.textMuted} strokeWidth={1.6} />
            )}
          </View>
        )}
        <View style={styles.info}>
          <Text style={styles.partName}>{part.name}</Text>
          <Text style={styles.partNumber}>{part.partNumber}</Text>
          <StatusPill
            label={part.condition.charAt(0).toUpperCase() + part.condition.slice(1)}
            tone="neutral"
          />
        </View>
        <View style={styles.priceStock}>
          <Text style={styles.price}>{formatRupees(part.price)}</Text>
          <StockBadge inStock={part.inStock ?? (part.stockQuantity ?? 0) > 0} />
        </View>
      </View>
    </PressableScale>
  );
}

function StockBadge({ inStock }: { inStock: boolean }) {
  const tone = inStock ? 'success' : 'danger';
  const label = inStock ? 'Available' : 'Out of stock';
  return <StatusPill label={label} tone={tone} />;
}

const styles = StyleSheet.create({
  top: { paddingHorizontal: spacing.lg },
  header: { marginBottom: spacing.lg },
  eyebrow: {
    ...typography.label,
    color: palette.textMuted,
    letterSpacing: 0.3,
  },
  title: { ...typography.display, color: palette.textPrimary, marginTop: spacing.xs },
  subtitle: { ...typography.body, color: palette.textSecondary, marginTop: spacing.xs },
  filterBar: {
    flexDirection: 'row',
    // Bottom-align: the labelled inputs are taller than the square icon
    // button; flex-end keeps the ⋮ button on the field line, not the labels.
    alignItems: 'flex-end',
    gap: spacing.sm,
  },
  filterField: { flex: 1, marginBottom: 0 },
  catGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
    marginBottom: spacing.md,
  },
  catTile: {
    flexBasis: '31%',
    flexGrow: 1,
    alignItems: 'flex-start',
    paddingVertical: spacing.md,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: palette.border,
  },
  catIconWrap: {
    width: 20,
    height: 20,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: spacing.sm,
  },
  catLabel: {
    ...typography.label,
    color: palette.textSecondary,
  },
  // A plain row between hairlines, no card (house rule).
  rareBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    borderTopWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: palette.border,
    paddingVertical: spacing.lg,
    marginBottom: spacing.md,
  },
  rareTitle: {
    ...typography.bodyMedium,
    color: palette.textPrimary,
  },
  rareSub: {
    ...typography.caption,
    color: palette.textSecondary,
    marginTop: 2,
    marginBottom: spacing.sm,
  },
  rareCtaText: {
    ...typography.label,
    color: palette.accent,
  },
  list: { paddingHorizontal: spacing.lg, paddingBottom: spacing.xxl },
  skeletonCard: { marginBottom: spacing.md },
  card: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: palette.border,
    paddingVertical: spacing.md,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  cardContent: { flex: 1, marginRight: spacing.md, flexDirection: 'row', gap: spacing.md, alignItems: 'center' },
  partPhoto: {
    width: 64,
    height: 64,
    backgroundColor: palette.surfaceAlt,
  },
  partPhotoEmpty: { alignItems: 'center', justifyContent: 'center' },
  info: { flex: 1 },
  partName: { ...typography.bodyMedium, color: palette.textPrimary, marginBottom: spacing.xs },
  partNumber: { ...typography.caption, color: palette.textSecondary, marginBottom: spacing.xs },
  priceStock: {
    alignItems: 'flex-end',
    gap: spacing.xs,
  },
  price: { ...typography.bodyMedium, fontSize: 18, color: palette.textPrimary },
});
