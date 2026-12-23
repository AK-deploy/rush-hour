-- Made-up people and made-up articles for the copy. Nothing here comes from a real app.
-- Every timestamp is fixed, so two replays of the same hour give the same answers.
TRUNCATE "_ArticleToTag","_UserFavorites","_UserFollows","Comment","Article","Tag","User" RESTART IDENTITY CASCADE;

INSERT INTO "User"(email,username,password,demo)
SELECT 'user'||g||'@example.test','user'||g,'not-a-password',true FROM generate_series(1,20000) g;

INSERT INTO "Tag"(name) SELECT 'tag'||g FROM generate_series(1,30) g;

INSERT INTO "Article"(slug,title,description,body,"authorId","createdAt","updatedAt")
SELECT 'a-'||g,'Title '||g,'A made-up article',repeat('lorem ipsum ',40),1+((g::bigint*7919)%20000)::int,
       timestamp '2026-12-01 00:00:00'+g*interval '20 seconds', timestamp '2026-12-01 00:00:00'+g*interval '20 seconds'
FROM generate_series(1,80000) g;

INSERT INTO "_ArticleToTag"("A","B") SELECT g,1+(g%30) FROM generate_series(1,80000) g;

-- comments: half a million spread out, plus 400 on each of the ten newest articles
INSERT INTO "Comment"(body,"articleId","authorId","createdAt","updatedAt")
SELECT 'nice post '||g,1+((g::bigint*104729)%80000)::int,1+((g::bigint*15485863)%20000)::int,
       timestamp '2026-12-10 00:00:00'+g*interval '1 second', timestamp '2026-12-10 00:00:00'+g*interval '1 second'
FROM generate_series(1,500000) g;
INSERT INTO "Comment"(body,"articleId","authorId","createdAt","updatedAt")
SELECT 'hot take '||g,79991+(g%10),1+((g::bigint*7919)%20000)::int,
       timestamp '2026-12-19 00:00:00'+g*interval '1 second', timestamp '2026-12-19 00:00:00'+g*interval '1 second'
FROM generate_series(1,4000) g;

-- likes: 200,000 spread out, plus 2,000 on each of the ten newest articles (the rush)
INSERT INTO "_UserFavorites"("A","B")
SELECT 1+((g::bigint*611953)%79990)::int,1+((g::bigint*7907)%20000)::int FROM generate_series(1,200000) g ON CONFLICT DO NOTHING;
INSERT INTO "_UserFavorites"("A","B")
SELECT a,1+((b::bigint*7919+a*31)%20000)::int FROM generate_series(79991,80000) a, generate_series(1,2000) b ON CONFLICT DO NOTHING;

-- follows: 100,000 spread out, plus 1,500 followers each for the ten newest authors
INSERT INTO "_UserFollows"("A","B")
SELECT 1+((g::bigint*611953)%20000)::int,1+((g::bigint*7907+g/20000)%20000)::int FROM generate_series(1,100000) g
WHERE 1+((g::bigint*611953)%20000)::int <> 1+((g::bigint*7907+g/20000)%20000)::int ON CONFLICT DO NOTHING;
INSERT INTO "_UserFollows"("A","B")
SELECT u."authorId",1+((b::bigint*104729+u."authorId")%20000)::int
FROM (SELECT DISTINCT "authorId" FROM "Article" WHERE id>79990) u, generate_series(1,1500) b
WHERE u."authorId" <> 1+((b::bigint*104729+u."authorId")%20000)::int ON CONFLICT DO NOTHING;

VACUUM ANALYZE;
