import { HandCoins } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import { POSSESSIONS_FIELD_KEY, type ShopItem, type WareSaleResult } from '@atlas/shared';
import { errorMessage } from '@/api/client';
import { useSellWare } from '@/api/queries';
import { EntityPicker, type PickedEntity } from '@/components/entity-picker';
import { ConvertedPrice, PriceCurrencyPicker } from '@/components/price-currency';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogTrigger } from '@/components/ui/dialog';
import { Input, Label } from '@/components/ui/inputs';
import { countOf, isPossessions, useLinkedEntries } from '@/lib/shop-utils';
import { useWorld } from '@/lib/world-context';

/** A ware's name, as a link to its entry when it has one the viewer can open. */
export function WareName({ item, className }: { item: ShopItem; className?: string }) {
  const { base } = useWorld();
  const linked = useLinkedEntries();
  const entry = item.entityId ? linked.get(item.entityId) : undefined;
  if (!entry) return <span className={className}>{item.name}</span>;
  return (
    <Link
      to={`${base}/e/${entry.id}`}
      title={`Open ${entry.name}`}
      className={`text-primary underline decoration-primary/40 underline-offset-4 hover:decoration-primary ${className ?? ''}`}
    >
      {item.name}
    </Link>
  );
}

/** The read-only list players and readers see: a shop's price list, or what a character owns. */
export function ShopCard({
  id,
  items,
  fieldKey,
}: {
  id: string;
  items: ShopItem[];
  fieldKey: string;
}) {
  const owned = isPossessions(fieldKey);
  if (items.length === 0) return <span className="text-sm text-muted-foreground">—</span>;
  return (
    <div className="space-y-2">
      {items.some((item) => item.price) ? <PriceCurrencyPicker /> : null}
      <ul id={id} className="divide-y rounded-lg border bg-card">
        {items.map((item, index) => {
          const soldOut = !owned && item.stock === 0;
          return (
            <li
              key={index}
              className={`flex items-baseline gap-3 px-3 py-2 ${soldOut ? 'opacity-60' : ''}`}
            >
              <div className="min-w-0 flex-1">
                <WareName item={item} className="font-medium" />
                {item.description ? (
                  <p className="text-[13px] text-muted-foreground">{item.description}</p>
                ) : null}
                {!owned && item.stock !== null ? (
                  <p className="text-xs text-muted-foreground tabular-nums">
                    {soldOut ? 'Sold out' : `${item.stock} in stock`}
                  </p>
                ) : null}
              </div>
              <div className="shrink-0 text-right text-sm tabular-nums">
                {owned ? <div className="font-medium">×{countOf(item)}</div> : null}
                {item.price ? (
                  <div className={owned ? 'text-xs text-muted-foreground' : 'font-medium'}>
                    {item.price}
                  </div>
                ) : null}
                {item.price ? (
                  <ConvertedPrice
                    price={item.price}
                    className="block text-xs text-muted-foreground"
                  />
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** What the page tells a wares list so it can sell: which entry it is on, and what to do after. */
export interface SellContext {
  entityId: string;
  /** False while the form holds unsaved edits: the list on screen is then not the stored one. */
  canSell: boolean;
  onSold: (result: WareSaleResult) => void;
}

/** "Sell to…": picks a buyer and a number, and moves the ware into the buyer's possessions. */
export function SellWareDialog({
  sell,
  fieldKey,
  index,
  item,
}: {
  sell: SellContext;
  fieldKey: string;
  index: number;
  item: ShopItem;
}) {
  const { world, typeById, typeByKey } = useWorld();
  const mutation = useSellWare(world.id, sell.entityId);
  const [open, setOpen] = useState(false);
  const [buyer, setBuyer] = useState<PickedEntity | null>(null);
  const [qty, setQty] = useState(1);

  const left = item.stock;
  const buyerCanOwn =
    buyer === null ||
    (typeById
      .get(buyer.typeId)
      ?.fieldSchema.some(
        (field) => field.key === POSSESSIONS_FIELD_KEY && field.type === 'inventory',
      ) ??
      false);
  const tooMany = left !== null && qty > left;
  const ready = buyer !== null && buyerCanOwn && !tooMany && qty >= 1;

  // Not a <form>: this dialog sits inside the entry's form in the React tree, and a form inside a
  // form is invalid HTML (React warns). Enter in the number box sells instead of saving the entry.
  function onSubmit() {
    if (!buyer || !ready) return;
    mutation.mutate(
      { index, fieldKey, name: item.name, buyerId: buyer.id, qty },
      {
        onSuccess: (result) => {
          toast.success(`Sold ${qty} ${item.name} to ${buyer.name}`);
          setOpen(false);
          sell.onSold(result);
        },
        onError: (error) => toast.error(errorMessage(error)),
      },
    );
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          setBuyer(null);
          setQty(1);
        }
      }}
    >
      <DialogTrigger asChild>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={!sell.canSell || left === 0 || item.name.trim() === ''}
          title={sell.canSell ? undefined : 'Save your changes first'}
        >
          <HandCoins /> Sell to…
          <span className="sr-only"> {item.name}</span>
        </Button>
      </DialogTrigger>
      <DialogContent
        title={`Sell ${item.name}`}
        description="The stock goes down here and the item goes into the buyer's Possessions, in one step."
      >
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label>Buyer</Label>
            <div>
              <EntityPicker
                preferTypeId={typeByKey.get('character')?.id}
                excludeId={sell.entityId}
                onSelect={setBuyer}
                trigger={
                  <Button type="button" variant="outline">
                    {buyer ? buyer.name : 'Choose who is buying'}
                  </Button>
                }
              />
            </div>
            {buyerCanOwn ? null : (
              <p className="text-xs text-destructive">
                {buyer?.name} has no Possessions field, so it cannot own things. Add one to its type
                in the type editor.
              </p>
            )}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="sell-qty">How many</Label>
            <Input
              id="sell-qty"
              type="number"
              min={1}
              max={left ?? 99_999}
              step={1}
              className="w-28"
              value={qty}
              onChange={(event) => setQty(Math.trunc(event.target.valueAsNumber) || 1)}
              onKeyDown={(event) => {
                if (event.key !== 'Enter') return;
                event.preventDefault();
                event.stopPropagation();
                onSubmit();
              }}
            />
            <p className={`text-xs ${tooMany ? 'text-destructive' : 'text-muted-foreground'}`}>
              {left === null
                ? 'There is no limit on this ware.'
                : `${left} in stock${tooMany ? ': not enough for that many.' : '.'}`}
              {item.price ? ` Priced at ${item.price}.` : ''}
            </p>
          </div>
          <DialogFooter className="mt-0">
            <Button type="button" onClick={onSubmit} disabled={!ready || mutation.isPending}>
              Sell
            </Button>
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  );
}
