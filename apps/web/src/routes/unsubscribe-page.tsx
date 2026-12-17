import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { errorMessage } from '@/api/client';
import { useUnsubscribeWiki } from '@/api/wiki-publishing-queries';
import { Brand } from '@/components/brand';
import { Button } from '@/components/ui/button';

/**
 * The page behind the "stop these emails" link in the daily summary. It works without signing in:
 * the address holds a signed token for one person and one wiki. Nothing happens until a button is
 * pressed, so a mail scanner opening the link changes nothing.
 */
export function Component() {
  const { token = '' } = useParams();
  const unsubscribe = useUnsubscribeWiki();
  const [error, setError] = useState('');
  const result = unsubscribe.data;

  async function stop(unfollow: boolean) {
    setError('');
    try {
      await unsubscribe.mutateAsync({ token, unfollow });
    } catch (problem) {
      setError(errorMessage(problem));
    }
  }

  return (
    <div className="mx-auto flex min-h-dvh max-w-md flex-col px-5 pt-10">
      <Brand />
      <div className="my-auto py-16">
        {result ? (
          <>
            <h1 className="font-serif text-3xl font-medium">
              {result.unfollowed ? 'You no longer follow this wiki' : 'No more emails'}
            </h1>
            <p className="mt-3 text-muted-foreground">
              {result.unfollowed
                ? `You will not hear about new entries in ${result.worldName ?? 'that wiki'} any more.`
                : `We will not email you about ${result.worldName ?? 'that wiki'} again. You still follow it, so new entries show on your Wikis you follow page.`}
            </p>
            {!result.unfollowed ? (
              <Button className="mt-6" variant="outline" onClick={() => void stop(true)}>
                Stop following too
              </Button>
            ) : null}
            <p className="mt-6 text-sm">
              <Link to="/" className="underline underline-offset-4">
                Back to Atlas &amp; Ink
              </Link>
            </p>
          </>
        ) : (
          <>
            <h1 className="font-serif text-3xl font-medium">Stop these emails?</h1>
            <p className="mt-3 text-muted-foreground">
              This stops the daily summary for one wiki you follow. You can turn it back on from the
              wiki&apos;s page.
            </p>
            {error ? <p className="mt-3 text-[13px] text-destructive">{error}</p> : null}
            <div className="mt-6 flex flex-wrap gap-3">
              <Button disabled={unsubscribe.isPending} onClick={() => void stop(false)}>
                Stop the emails
              </Button>
              <Button
                variant="outline"
                disabled={unsubscribe.isPending}
                onClick={() => void stop(true)}
              >
                Stop and unfollow
              </Button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
